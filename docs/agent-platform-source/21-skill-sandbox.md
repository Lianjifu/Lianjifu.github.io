# 模块 21 · 技能与沙箱实现

> 技能是管理员上传的代码包，跑在沙箱里。这一篇讲技能与工具怎么在同一个入口上共存、沙箱容器怎么加固、以及当前隔离强度到哪为止。

---

## 0. 目录

| 序号 | 章节 | 核心内容 | 篇幅 |
|---|---|---|---|
| 1 | 技能是什么 | 两张表 · 与工具的统一入口 · 网络策略三档 | 3 节 |
| 2 | 沙箱运行时 | 两种执行器 · 容器加固 · 镜像白名单 · 作业校验 | 4 节 |
| 3 | 工具协议接入 | JSON-RPC · 探测接口 | 2 节 |
| 4 | 已知限制 | 五处 | 2 节 |

### 0.1 章节导航

```mermaid
flowchart LR
    A["1 技能是什么"] --> B["2 沙箱运行时"]
    B --> C["3 工具协议接入"]
    C --> D["4 已知限制"]
```

---

## 1. 技能是什么

### 1.1 两张表

| 表 | 职责 | 关键列 |
| --- | --- | --- |
| `admin_skill_packages` | 技能包 | id / tenant_id / name / version / manifest(JSONB) / **network_policy**(ENUM) / cpu_quota / memory_bytes / timeout_seconds / status |
| `admin_skill_invocations` | 调用记录 | id / skill_id / turn_id / status / input / output / duration_ms |

技能包的关键列里，四个是资源约束：网络策略、CPU 配额、内存上限、超时时间。这四个在创建时就必须声明完整。

`network_policy` 是建表时定义的枚举，在迁移 0005 里，取值三种：`none` / `default` / `unrestricted`。

调用记录带轮次标识，所以能查出「这次对话调了哪个技能」。

### 1.2 与工具共用一个入口

智能体的工具白名单里，**技能与工具统一进同一个字段**，都通过绑定读取器取出来。

执行时的顺序是技能 → 沙箱 → 目录工具，同名时技能先执行。

这样设计的收益是智能体的配置格式统一——「这个智能体会哪些动作」是一个列表，不需要区分两类。代价是命名冲突要靠执行顺序解决，而顺序规则只有一条，管理员看不出自己踩了坑。

### 1.3 网络策略的三档与收窄

声明的三档是：`none`（完全断开）、`default`（默认）、`unrestricted`（不受限）。

**运行时实际只认两档。** 沙箱服务的作业校验里：

```python
network = str(limits_raw.get("network") or "none")
if network not in {"none", "bridge"}:
    network = "none"
```

不在允许集合里的一律收窄成完全断开。这是一条**白名单式收窄**——声明的权限只能被收紧，不能被放宽。

而 `unrestricted` 这个取值在运行时会被映射成 `bridge`（可出网），不是字面意思的「不受限」。

### 1.4 低风险技能强制断网

还有一条覆盖规则：**风险等级为低的技能，强制完全断网**，不管它声明了什么。

理由是低风险技能不需要出网——它做的是本地计算类的动作。给一个不需要网络的技能开网络，是纯粹的敞口。

## 2. 沙箱运行时

### 2.1 两种执行器

沙箱运行时在 `backend/runtimes/sandbox_runtime/src/qzdap/runtimes/sandbox_runtime/`：

| 文件 | 职责 |
| --- | --- |
| `executor.py` | 执行器：gVisor 与内存桩 |
| `service.py` | 作业编排、镜像白名单校验 |
| `settings.py` | 沙箱相关配置 |
| `jobs.py` | 作业的数据形状 |
| `routes.py` | 运行时自己的接口 |
| `app.py` | 运行时应用 |

`executor.py` 里有两种实现：一个通过 Docker 引擎接口跑 gVisor 容器，一个在内存里跑的桩。

桩用于本地开发——它不真的起容器，但能跑通整条链路。

### 2.2 容器加固

gVisor 执行器创建容器时给的配置：

```python
"NetworkDisabled": network == "none",
"HostConfig": {
    "Runtime": "runsc",
    "NetworkMode": network,
    "Memory": memory_bytes,
    "NanoCpus": nano_cpus,
    "PidsLimit": job.limits.pids,
    "ReadonlyRootfs": True,
    "CapDrop": ["ALL"],
    "SecurityOpt": ["no-new-privileges"],
    "Tmpfs": {"/tmp": "rw,nosuid,nodev,size=64m"},
    "Binds": [f"{work}:/work:rw"],
    "Privileged": False,
},
```

逐条看：

| 配置 | 挡什么 |
| --- | --- |
| 运行时为 gVisor | 系统调用被沙箱内核拦截，而不是直接进宿主内核 |
| 只读根文件系统 | 改不了系统文件 |
| 丢弃全部内核能力 | 容器默认带的能力里有些足以提权 |
| 禁止提权 | 阻断提权路径 |
| 进程数上限 | 防止 fork 炸弹 |
| CPU 与内存限额 | 防止资源耗尽 |
| 临时目录限额 64 MB | 防止写满磁盘 |
| 非特权模式 | 最后一道 |

临时目录那行还带了 `nosuid` 与 `nodev`——禁止执行其中的文件、禁止创建设备节点。

工作目录挂载为读写，且是唯一可写的位置。

```mermaid
flowchart TB
    PKG["管理员上传的技能包"] --> CHECK["沙箱侧重新校验"]
    CHECK -->|镜像不在白名单| REJ["拒绝执行"]
    CHECK -->|通过| IMG["白名单内的镜像"]
    IMG --> RUN["gVisor 容器"]
    RUN --> RO["只读根文件系统"]
    RUN --> CAP["丢弃全部内核能力"]
    RUN --> LIM["进程数 / CPU / 内存限额"]
    RUN --> TMP["临时目录 64 MB<br/>禁执行 · 禁设备节点"]
    RUN --> WORK["唯一可写：挂载的工作目录"]
```

校验在沙箱侧而不是技能侧——技能包里的声明来自上传者，不可信。容器里的六项加固互相独立，任意一项被绕过，其余几项仍然挡着。


### 2.3 镜像白名单

白名单在 `settings.py` 的 `QZDAP_SANDBOX_IMAGES` 里，逗号分隔。

校验在 `service.py:34`，执行之前：

```python
raise JobRejected("SANDBOX_IMAGE_DENIED", f"image {image} is not allowed")
```

这是**准入**而不是审计。不在名单里的镜像直接拒绝执行。

白名单挡住的是「技能包指定一个带恶意镜像的地址」这类攻击。管理员上传技能时只能从允许的镜像里选。

### 2.4 作业校验的六道

`service.py` 在接受作业时逐项校验，每一项都有独立的错误码：

| 校验 | 错误码 |
| --- | --- |
| 作业种类合法 | `SANDBOX_BAD_KIND` |
| 镜像在白名单内 | `SANDBOX_IMAGE_DENIED` |
| 命令是非空字符串列表 | `SANDBOX_BAD_COMMAND` |
| 超时时间在范围内 | `SANDBOX_BAD_TIMEOUT` |
| 传入文件是对象 | `SANDBOX_BAD_FILES` |
| 单个文件不超过上限 | `SANDBOX_FILE_TOO_LARGE` |

这些校验在**沙箱侧**做，不在技能侧。技能侧传什么都不算数，沙箱侧重新判一遍。

### 2.5 gVisor 不可用时直接失败

执行前会调 `ensure_runsc`，查 Docker 的运行时列表，没有 `runsc` 就抛 `SANDBOX_RUNSC_UNAVAILABLE`。

Docker 本身不可用时抛 `SANDBOX_DOCKER_UNAVAILABLE`。

这条规则让「本地开发需要 Docker 支持 gVisor」变成一个明确的启动错误，而不是运行到一半才发现。

### 2.6 资源下限

创建容器时对资源做了下限保护：

```python
memory_bytes = max(32, job.limits.memory_mb) * 1024 * 1024
nano_cpus = max(100, job.limits.cpu_millis) * 1_000_000
```

内存至少 32 MB，CPU 至少 100 毫核。声明成 0 或者负数不会导致容器起不来。

### 2.7 网络模式只有两档

容器创建时：

```python
network = "none" if job.limits.network != "bridge" else "bridge"
```

只有 `bridge` 之外的任何值都变成完全断网。这与 1.3 节的收窄规则是同一条规则的两次执行——声明侧收窄一次，执行侧再收窄一次。

## 3. 工具协议接入

### 3.1 JSON-RPC

技能可以登记一个工具协议服务器。客户端在 `adapter/mcp/mcp_client.py`，按 JSON-RPC 通信。

登记时平台会探测一次服务器，确认它能响应、有哪些工具。

### 3.2 探测接口

探测走 `POST /api/admin/skills/mcp/probe`。管理员填了服务器地址之后先探一次，探通了再保存。

探测在保存之前做，避免把一个连不上的地址存进配置里。

## 4. 已知限制

### 4.1 五处

**出站没有域名级白名单。** 网络策略只有断网与出网两档，出网档不能限定目标域名。方案写在 `docs/planned/sandbox-network-egress-control.md`，代码还没落地。

**「不受限」这个声明值实际上不存在。** 它在运行时被映射成可出网。

**gVisor 缺失时直接失败。** 本地开发机上没装 gVisor 就跑不了技能，只能用内存桩。

**沙箱工作目录没有绑定租户工作区。** 沙箱侧看到的是一次性的工作目录，路径与租户工作区无关。

**没有出站流量的域名记录。** 工具侧记了出站事件，但沙箱容器自身的出站没有按域名留痕。

### 4.2 没覆盖的部分

这一篇讲技能与沙箱。工具侧的调用入口与可靠性保障，归模块 20。知识源的同步与索引，归模块 22。
