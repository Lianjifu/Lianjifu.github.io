---
title: 设计列族存储系统的 LSM 与 Compaction
desc: 100TB 宽表、20 万 QPS 写入背后，LSM 把随机写推迟到后台：compaction 一旦追不上，写放大、读放大与空间放大就会一起回来。
type: design
---

> 集群扩容那天，写入 QPS 从 20 万涨到 22 万，按容量算还有余量。半小时后写请求开始排队，日志里出现 `write stall`；同时点查 P99 从 18ms 涨到 300ms。运维先加 TabletServer，没有用；再换更快的磁盘，还是没有用。真正的问题埋在后台：compaction 队列积压了 1.7TB，追不上前台写入。
>
> 同一套集群还有两个老问题。row key 用时间戳前缀，新写入全部落到最后一个 tablet，20 万 QPS 实际只用到约 1% 的分片；删除操作只写墓碑，三个月前的数据还占着磁盘，空间使用率只涨不降。三件事落在同一个设计的三个面上：LSM 把随机写变成顺序写，代价是写放大、读放大与空间放大。
>
> 设计一套以 Bigtable 为参照的分布式列族存储，需要把 row key 当成分区与索引的共同入口，把后台 compaction 当成一等公民，并在单行原子、多版本、列族局部性与二级索引之间划出清晰边界。

## 业务场景与边界：100TB 的列族宽表

### 事故现场与业务规模

在线画像、推荐特征与搜索物料存放在一张稀疏宽表里，业务按用户或物料 ID 点查，偶尔做小范围前缀扫描，写入持续且集中在白天。行稀疏到很多列根本不存在，不同业务线共享同一行但读写各自的列组，数据要保留多版本供回溯与特征对比。

| 维度 | 取值 |
|---|---|
| 数据量 | 100TB |
| 行数 | 1000 亿 |
| 单行大小 | 约 1KB |
| 写入峰值 | 20 万 QPS |
| 读取峰值 | 50 万 QPS |
| tablet 大小 | 1GB 左右 |
| tablet 数量 | 约 10 万个 |
| 副本数 | 3，约 300TB |

那次事故从 20 万 QPS 涨到 22 万 QPS 开始，按容量算还有余量，半小时后写请求开始排队，日志里出现 `write stall`，点查 P99 从 18ms 涨到 300ms。先加 TabletServer 没有用，再换更快的磁盘还是没有用；后台 compaction 队列积压 1.7TB，追不上前台写入，才是根因。同一套集群还有两个老问题：时间戳前缀 row key 让新写入全部落到最后一个 tablet，20 万 QPS 实际只用到约 1% 的分片；删除只写墓碑，三个月前的数据还占着磁盘。

### 目标、SLO 与非目标

点查 P99 小于 20ms，写入 P99 小于 10ms，compaction 滞后小于 1 小时。数据模型是稀疏、分布式、持久化的多维有序映射，结构写成 `(row_key, column_family:qualifier, timestamp) → value`：row key 按字典序全局有序，column family 是访问控制与局部性单位，timestamp 支撑多版本。

非目标同样要写明：不提供跨行事务，不做复杂 join，不内建通用二级索引与 SQL 优化器，不承诺关系库那样的强 ACID 多表语义，也不负责底层文件系统的副本修复。跨行事务需求应该在选型阶段换数据库，不能在这套宽表上模拟。硬约束是只有 row key 一个有序索引、单行操作原子、tablet 以 row range 切分、数据持久化依赖底层 GFS 的三副本。

### 不可逆决策与边界

下面六项一旦落在线上，改动就要重写存储层、重分布数据或重做恢复流程：

1. **row key 同时决定 tablet 分区与唯一有序索引**：数据按 row range 分布，所有读写都靠 row key 路由；改主键或加二级索引要重写全表并迁移 tablet。
2. **存储引擎选 LSM，写入只追加**：WAL、MemTable、SSTable、compaction 全部围绕它构建，换 B+ 树要重写存储层与恢复流程。
3. **单行操作原子，不提供跨行事务**：应用数据模型与并发控制按行归属设计，后补跨行事务需要两阶段提交或额外协调层。
4. **column family 作为访问控制与局部性单位**：schema、权限与 compaction 分组依赖它，合并或拆分列族要重写存量 SSTable。
5. **Master 只做元数据与调度，不参与数据面**：客户端定位 tablet、TabletServer 承担读写已固化，让 Master 转发数据会引入吞吐瓶颈与重写协议。
6. **tablet 按 row range 分裂**：分裂边界、负载均衡与路由缓存都依赖它，改哈希分片会破坏范围扫描局部性。

## 核心矛盾与容量：把随机写推迟到后台

### 容量账与三大放大

| 指标 | 计算 | 结果 |
|---|---|---|
| 原始数据 | 1000 亿 × 1KB | 约 100TB |
| 含三副本 | 100TB × 3 | 约 300TB |
| tablet 数 | 100TB ÷ 1GB | 约 10 万个 |
| 写入带宽 | 20 万 × 1KB | 约 200MB/s |
| 读取带宽 | 50 万 × 1KB | 约 500MB/s |
| MemTable 阈值 | 每 tablet 约 128MB | 满后刷盘 |
| Bloom 内存 | 1000 万位对 100 万 key | 约 1.25MB |
| compaction 写放大 | 约 5 到 10 倍 | 随层数变化 |

写放大是 LSM 的固有成本：前台只做 WAL 追加与内存写，后台 compaction 反复重写 SSTable。300TB 副本是能对着账单核的明账，5 到 10 倍写放大是随写入速率线性增长的暗账，消耗的磁盘 IO 又和前台读共享。读放大来自层数，空间放大来自版本与墓碑，热点放大的根源是顺序前缀 row key 把写入集中到最后一个 tablet；加盐、哈希前缀、反转时间戳、预分区都能打散热点。三者不可能同时压到最低，分层策略是在它们之间分配预算。容量账上存储最大，compaction IO 次之，读 IO 与网络居中；供给约束里 compaction 带宽与磁盘 IO 决定写入上限，SSTable 层数决定读取上限。

![Compaction 与三大放大：写放大、读放大、空间放大在队列积压时一起回来](figs/15-compaction-amplification.svg)

### 第一版假设与证伪

- **row key 用时间戳前缀最自然**：写入按时间递增，前缀高度集中，20 万 QPS 全部打进最后一个 tablet，集群其余分片闲着；必须先按访问模式设计、按热点加盐或反转时间戳打散。
- **Bloom Filter 能减少读 IO，所以层数不用管**：Bloom 能跳过「一定不存在」的 SSTable，挡不住「确实存在却分散在多层」的合并成本；后者只能靠层级裁剪、major compaction 与缓存解决。以 100 万 key、1000 万位、7 个哈希函数为例，误判率约 0.8%，位数组约 1.25MB。
- **删除就是删除，空间会自己降**：删除在 LSM 里表现为写一条墓碑，空间不会自动回收，必须靠 TTL 与定期 major compaction 清理；没有 major compaction，三个月前的数据仍占着磁盘。
- **Bigtable 有索引，按标签查应该能查**：系统只有 row key 一个有序索引，按其他字段查询需要应用维护 `index:field:value` 到 `row_key` 的索引表，并对齐主表的最终一致性。

第一版把 Bigtable 当成「写得很快的宽表」：row key 用时间戳前缀，写入直接 `Put`，删除直接 `Delete`，列族按业务名词建了十几个，没有 TTL，也没有监控 compaction 队列。旧稿里那次事故，正是这些假设在真实写入洪峰下同时失效。

### Compaction 分层、限速与写停滞

LSM 把随机写变成顺序写，也把压力推给后台 compaction。MemTable 达到阈值后冻结成只读并刷写为不可变 SSTable；SSTable 层数越多，读放大越高，后台需要持续把上层的多版本与墓碑合并进下层，收回空间并减少读时要检查的文件数。压缩追不上写入时，待合并字节持续上涨，最终触发 write stall，让前台写入排队。

治理 compaction 要把后台当一等公民：按层或分级合并，控制层数与单次合并体积；给 compaction 配独立限速与资源，避开业务高峰；写入限流看 pending compaction 与 write stall，不能只看 QPS 是否到顶。目标是让前台写入不 stall，而不是让某一次合并尽快跑完。

## 系统架构与链路：控制面定位，数据面写进 LSM

### 服务边界与核心接口

| 服务 | 职责 | 同步或异步 |
|---|---|---|
| Master | tablet 分配、负载均衡、schema、元数据调度 | 同步处理控制请求 |
| TabletServer | 管理 tablet 的读写、MemTable 与 WAL | 同步处理数据请求 |
| Chubby | 锁、选主、元数据根 | 同步 |
| GFS | 持久化 WAL 与 SSTable | 同步写路径依赖 |
| Compaction 服务 | 后台合并与清理过期版本 | 异步 |
| Bloom 与块缓存 | 过滤器与热数据缓存 | 本地读取 |

核心 API 收敛成六类：点查、写入、删除、范围扫描、建表与列族、分裂 tablet。Master 不参与数据面读写，只回答「这个 row 在哪个 tablet」以及 tablet 的分配、迁移与 schema 变更；客户端拿到路由后直接访问 TabletServer。Master 故障时已有 tablet 继续读写，受影响的是新 tablet 分配与迁移。

### 主架构

```mermaid
flowchart LR
  CL["客户端"] -->|定位 row 所在 tablet| M["Master 元数据与调度"]
  M -->|分配与迁移 tablet| TS["TabletServer 集群"]
  CL -->|读写请求直连| TS
  TS -->|顺序追加| WAL["WAL 写入 GFS"]
  TS -->|内存写入| MT["MemTable 跳表或红黑树"]
  MT -->|达到阈值冻结刷盘| ST["SSTable 不可变有序文件"]
  ST -->|后台合并| CP["Compaction 服务"]
  ST -->|持久化| GFS["GFS 三副本"]
  WAL --> GFS
  M -->|选主与元数据根| CH["Chubby 锁与选主"]
```

控制面与数据面分开之后，Master 不再是吞吐瓶颈；它决定 tablet 分裂与迁移，TabletServer 故障后由 Master 重新分配其 tablet。Chubby 负责选主与锁，避免出现双 Master，同时充当元数据根的协调点。底层 GFS 负责文件持久性与副本，操作系统页缓存、网络硬件与上层 SQL 引擎都在系统边界外。

### 写路径：WAL、MemTable 与 SSTable

```mermaid
flowchart TD
  P["Put 或 Delete 请求"] --> W["顺序追加 WAL 到 GFS"]
  W --> M["写 MemTable 新版本或墓碑"]
  M --> K{"MemTable 达到阈值"}
  K -->|否| R["返回写入成功"]
  K -->|是| F["冻结为只读 MemTable 并切换新 WAL"]
  F --> S["顺序刷写为不可变 SSTable"]
  S --> C["分层 compaction 归并版本与墓碑"]
  C --> E["清理过期数据并回收空间"]
```

写请求先顺序追加 WAL 保证崩溃恢复，再写入内存里的 MemTable，通常用跳表或红黑树支持有序遍历与并发读写。MemTable 达到阈值后转为只读，后台线程顺序刷写成不可变 SSTable，同时建立新的活跃 MemTable 与 WAL。更新写新版本，删除写墓碑；同一个 key 因此可能分散在多个 SSTable 里，由 minor 与 major compaction 归并、清理过期版本与被覆盖数据，回收空间并降低读放大。写路径只有追加，没有原地更新，LSM 把随机写转成顺序写的机制全部在这里。

![LSM 写路径：WAL、MemTable、SSTable 与 Compaction，前台追加后台重写](figs/15-lsm-write-path.svg)

### 读路径：MemTable、Bloom 与多层合并

```mermaid
sequenceDiagram
  participant C as 客户端
  participant T as TabletServer
  participant MM as MemTable
  participant BL as Bloom 与稀疏索引
  participant ST as 多层 SSTable
  C->>T: 按 row_key 点查
  T->>MM: 查活跃与只读 MemTable
  alt MemTable 命中最新版本
    MM-->>T: 返回 value 与 timestamp
  else 需要查磁盘
    T->>BL: 逐层判断 SSTable 是否可能存在
    BL-->>T: 返回候选 SSTable 与块起始偏移
    T->>ST: 读块缓存或磁盘块并按新到旧合并
    ST-->>T: 返回最新版本
  end
  T-->>C: 返回 value 或不存在
```

读操作按新到旧的顺序检查活跃 MemTable、只读 MemTable 与各层 SSTable。Block Cache 缓存热数据块；Sparse Index 在 SSTable 内按块记录起始 key 与偏移，先二分定位块再读磁盘；Bloom Filter 回答「一定不存在」或「可能存在」，返回「一定不存在」时直接跳过该 SSTable，省掉无效随机 IO。读放大的根在层数：一次点查可能碰多个 SSTable，每层都可能产生一次 IO，Bloom 挡不住「确实存在但分散在多层」的合并开销。

![LSM 读路径：MemTable、Bloom、稀疏索引与多层合并，读放大来自层数](figs/15-lsm-read-path.svg)

### Tablet 分裂、迁移与负载均衡

```mermaid
flowchart LR
  W["持续写入与扫描"] --> T1["TabletServer 上的 tablet"]
  T1 --> H{"row 分布或负载超阈值"}
  H -->|单个 tablet 过大| S["按 row range 边界分裂"]
  H -->|热点或节点更忙| M["Master 迁移 tablet"]
  S --> L["分裂与迁移限速错峰"]
  M --> L
  L --> C["Chubby 记录根元数据并刷新路由"]
```

tablet 按 row range 划分，过大时沿 row key 边界分裂；Master 根据负载迁移 tablet，避免热点集中在少数节点；TabletServer 故障后，Master 将其上的 tablet 重新分配。分裂与迁移会短暂增加延迟，需要限速与错峰安排。预分区能避免上线即热点，分区数远超实际需要又会增加 Master 的元数据负担。数据模型适合海量稀疏宽表与按 row key 的读写，不适合复杂 join；选型要看访问模式，而不是盯着「哪个更新」。

## 数据模型与接口：row key 决定一切

### 事实源、数据模型与接口契约

| 数据 | 存储 | 事实源或派生 | 关键设计 |
|---|---|---|---|
| WAL | GFS | 写入恢复事实源 | 顺序追加、多副本 |
| MemTable | 内存 | 内存态 | 跳表或红黑树，可并发读写 |
| SSTable | GFS | 持久化事实源 | 有序、不可变，多版本 |
| Tablet 元数据 | Chubby 与 Master | 事实源 | 根表、tablet 路由 |
| Bloom Filter | SSTable 附属 | 派生 | 无假阴性、有假阳性 |
| 稀疏索引 | SSTable 内 | 派生 | 每个块起始 key 与偏移 |
| 二级索引表 | 应用维护的另一张表 | 派生 | `index:field:value` 到 `row_key` |

事实源分成持久化的 WAL 与 SSTable：WAL 保证崩溃前的写入不丢，SSTable 是最终落盘的数据集合，MemTable 只是内存中的活跃副本。tablet 路由与根元数据由 Chubby 与 Master 维护；Bloom、稀疏索引与块缓存都是可由 SSTable 重建的派生结构。二级索引不在系统内建，它由应用写入另一张表，因此索引表本身也要防热点，并与主表做一致性补偿。

```text
get(table, row_key, cf, qualifier, timestamp?) -> values
put(table, row_key, cf, qualifier, timestamp, value) -> ack
delete(table, row_key, cf, qualifier, timestamp) -> ack
scan(table, start_row, end_row, cf, limit, timeout) -> rows
create_table(table, column_families) -> schema_version
split_tablet(tablet_id, split_row_key) -> new_tablet_ids
```

`put` 写入 WAL 并进入 MemTable 后确认；`delete` 写墓碑，删除可见性按时间戳与 TTL 判定；`scan` 必须带范围、行数上限与超时，全表扫描在网关层直接拒绝，不能靠调用方自觉。一致性口径是单行读写原子，跨行事务不提供或代价过高；timestamp 支撑读取最新或指定版本；副本持久性由底层 GFS 三副本保证，Master 故障不影响已有 tablet 的读写。

### Row Key 与 Column Family 设计

row key 同时决定分区与索引，设计前缀时要同时回答写入是否均匀落到全部 tablet、主要查询是点查还是范围扫描。纯时间戳前缀会把写入压到最后一个 tablet，常见打散方式是 `salt + timestamp`、哈希前缀或反转时间戳；把经常一起查询的数据放在相邻 row key，能提升范围扫描局部性，加盐又会破坏这种局部性。加盐只在写入热点确实存在时使用，否则会平白牺牲范围扫描效率。

column family 是访问控制与局部性单位，同一列族的数据存在一起，减少无关 IO；列限定符可以动态增加，适合稀疏宽表。列族按访问模式划分，控制数量；按业务名词建十几个列族会把 compaction 与内存开销一起放大。一个具体例子是 `row_key = com.google/www/2026-11-22#abc`，列族取 `anchor` 与 `contents`，限定符为 `cnn.com`，timestamp 记录版本，同一行里不存在其他列时无需预留空间。

![Row key 与 Tablet 分区：时间戳前缀把写入压到最后一个分片，预分区与加盐打散](figs/15-rowkey-hotspot-tablet.svg)

### Bloom Filter 的边界

Bloom 由 m 位 bit 数组与 k 个哈希函数组成。插入时把 k 个位置置 1；查询时全部为 1 才返回「可能存在」。它没有假阴性、有假阳性；标准 Bloom 不支持删除，counting Bloom 可以。误判率近似 `(1 - e^(-kn/m))^k`，需要按数据量设计 m 与 k。n 等于 100 万、m 等于 1000 万、k 等于 7 时，误判率约 0.8%，位数组约 1.25MB。它适合 SSTable 查找、缓存穿透与 URL 去重这类「先排除不存在」的场景，解决不了存在数据分散在多层带来的读放大。

### 多版本、墓碑与二级索引

timestamp 支持多版本读取，读取可取最新版本或指定历史版本；TTL 控制历史保留时长，墓碑与过期版本在 compaction 后真正回收。删除写入墓碑而不是释放空间，没有 TTL 与定期 major compaction，墓碑和旧版本会长期占着磁盘，空间账单对不上。只读性能优化与空间回收之间靠分层 compaction 和 major compaction 排期平衡。

需要按标签等非 row key 字段查询时，应用维护 `index:field:value` 到 `row_key` 的索引表。索引表与主表要么同事务写入，要么异步补偿，再用对账任务修正偏差；索引延迟必须进入监控。选型阶段能接受单行原子就继续使用，需要跨行事务的场景直接换数据库。

![多版本、墓碑与二级索引：删除不会立即释放空间，二级索引由应用维护](figs/15-bloom-multiversion.svg)

## 方案取舍与兜底：compaction 是一等公民

### 候选方案与关键决策

LSM 与 B+ 树的边界很清楚：LSM 顺序追加、写入吞吐高，但读要经过多层合并，存在读放大；B+ 树原地更新、读延迟稳定，但随机写会撞上磁盘与缓冲池。LSM 适合写多、海量稀疏宽表；B+ 树适合读多、事务与 join。方案选择上，Bigtable 用稀疏宽表加 LSM、Master 加 TabletServer，适合海量写与按 row key 访问；HBase 是 Bigtable 的开源实现，适合 Hadoop 生态；Cassandra 用去中心 LSM 面向多写高可用；RocksDB 是嵌入式 LSM；MySQL 用 B+ 树、ACID 与丰富二级索引，适合事务与 join。选型判据只有两条：要不要 join 与事务，读多还是写多。

| 决策 | 代价 | 收益 | 重新评估条件 |
|---|---|---|---|
| LSM 存储 | 读写与空间放大 | 写吞吐高 | 读显著多于写时考虑 B+ 树 |
| 单行原子 | 无跨行事务 | 结构简单、可用性高 | 资金等事务场景换库 |
| row key 加盐 | 范围扫描变难 | 打散写入热点 | 以范围查询为主时改用组合前缀 |
| 多版本保留 | 空间成本上升 | 历史可查 | 用 TTL 与版本上限控制 |
| 二级索引应用维护 | 一致性复杂 | 支持多维查询 | 查询很少时接受范围扫描 |
| 预分区 | 需要规划 | 避免上线即热点 | 数据量小可交给自动分裂 |

MySQL 的 B+ 树读延迟稳定、事务完整，100TB、20 万 QPS 的宽表写入却会落到持续随机写，单机磁盘与缓冲池撑不住；Bigtable 只有 row key 一个有序索引、单行原子，换来的是海量稀疏数据下的顺序写吞吐与线性扩展。

### 失败矩阵与护栏降级

| 故障 | 影响 | 兜底与降级 |
|---|---|---|
| Master 宕机 | 无法分配新 tablet | Chubby 选主，已有 tablet 继续读写 |
| TabletServer 宕机 | 其 tablet 短暂不可用 | Master 重新分配，副本恢复 |
| GFS 变慢或故障 | 写延迟上升 | 重试、限流，必要时只读 |
| compaction 落后或队列积压 | 读放大与写停滞 | 限制写入、扩充 compaction 资源、调整分层策略 |
| 顺序前缀热点 | 单 tablet 过载 | 加盐、分裂、迁移、预分区 |
| 墓碑堆积 | 空间膨胀 | TTL 加定期 major compaction |
| 全表扫描 | 磁盘与网络被拖垮 | 网关限制范围与超时，拒绝全表扫描 |
| 二级索引延迟 | 按标签查询缺结果 | 异步补偿与对账任务修正 |

护栏按层次落位。schema 侧避免纯时间戳前缀，限制单行大小，列族按访问模式划分并控制数量，复杂查询预分区。写路径保证 WAL 先落盘再确认，控制单批大小，写入限流的触发条件是 pending compaction 超过阈值，不能只看 QPS 是否到顶。读路径按数据量设计 Bloom 参数，监控块缓存命中率，限制扫描范围与超时，热点 row 加缓存或拆分。compaction 分层并限速，避开业务高峰，监控 pending compaction 与写停滞，定期 major compaction 清理墓碑；目标是让前台写入不 stall，而不是让单次合并尽快跑完。tablet 的分裂与迁移限速错峰，Master 通过选主快速切换，监控热点与离线 tablet。

### 用户画像宽表案例与常见失败

需求是按用户读写、列多且稀疏、需要多版本。row key 用 `hash(user_id) + user_id` 打散热点；列族分为 `profile` 基本信息、`behavior` 行为特征、`model` 模型分；写入走 WAL、MemTable 与 flush，批量导入；点查走 Bloom 与缓存，按用户前缀做范围扫描；版本用 timestamp 加 TTL 保留最近若干版；按标签查询时维护倒排索引表并按异步补偿对齐。

常见失败有三类：用 `user_id` 直接做前缀让大用户形成热点；列族按业务名词建得过多，读 IO 放大；不做 TTL，墓碑与历史版本让空间持续膨胀。遇到点查 P99 上升时先看层数与 Bloom 是否失效，遇到删除后空间不降时定位墓碑是否等到 major compaction，遇到索引结果缺失时查主表与索引表的写入是否同步。

## 演进路线与验收：compaction 追不上时一起回来

### 演进路线与十倍瓶颈

![演进路线：从单机宽表到多区域部署的六个阶段](figs/15-evolution-roadmap.svg)

扩容十倍时先坏 compaction：写停滞与读放大一起回来，靠分层、限速与扩容；接着是磁盘带宽，写入延迟上升，靠增加节点与压缩；tablet 数增长带来 Master 元数据压力，需要调大 tablet 与分区治理；热点 tablet 打满单分片，靠加盐、预分区与迁移；读缓存命中率下降，靠扩缓存与完善 Bloom；二级索引放大写与延迟，靠异步批量与对账。

运行时阈值落到可操作动作：pending compaction 持续超过阈值或出现 write stall，立即限流写入并扩充 compaction 资源；单 tablet 负载或大小超过阈值触发分裂与迁移；墓碑数量与空间放大比例持续上升触发 major compaction；Bloom 误判率上升或块缓存命中率下降时重建过滤器、扩缓存；热点 tablet 叠加迁移延迟时优先加盐与路由调整。

### 观测、压测与成本优化

观测分五组：延迟看读写 P99 与扫描耗时；吞吐看 QPS 与读写带宽；LSM 看 flush 次数、compaction 队列、pending 字节与 write stall；tablet 看数量、热点、分裂与迁移；空间看使用率、墓碑数量与版本数。事件统一带 `trace_id`、`table`、`tablet_id`、`row_key_hash`、`op`、`latency_ms`、`bytes`、`level`、`compaction_id`、`reason_code`、`degraded`，按阶段记录 `get.served`、`put.applied`、`scan.timeout`、`tablet.split`、`tablet.migrated`、`tablet.offline`、`memtable.flush`、`compaction.started`、`compaction.completed`、`hotspot.detected`、`bloom.false_positive`、`tombstone.backlog`，原因码用 `ROW_`、`TAB_`、`LSM_`、`AUTH_` 前缀分类。

压测覆盖顺序 row key 热点、写入洪峰与 compaction 追赶、大范围扫描与超时、tablet 分裂与迁移、Master 切换；compaction 追赶必须单独压，因为它检验的是持续写入能力，瞬时峰值看不出后台欠账。演练要包含 TabletServer 故障后的重分配、GFS 变慢、二级索引延迟与空间膨胀恢复。成本优化从 Snappy 或 Zstd 压缩、TTL 与版本数限制、分层 compaction 控制写放大、冷数据归档到对象存储开始；优化不能把耐久性与读延迟一起削掉。

### 一页纸速查

| 主题 | 关键结论 | 自检问题 |
|---|---|---|
| 模型 | `(row_key, cf:qualifier, timestamp) → value`，row key 全局有序 | 查询是否围绕 row key 设计 |
| 写入 | WAL 先落盘，MemTable 满后刷 SSTable | 删除与更新是否按新版本或墓碑处理 |
| 读取 | MemTable、Bloom、稀疏索引、SSTable 按新到旧合并 | Bloom 参数与层数都在监控里吗 |
| 放大 | 写放大 5 到 10 倍，读放大来自层数，空间放大来自版本与墓碑 | 三项放大有指标吗 |
| 分片 | tablet 按 row range 分裂，Master 迁移，row key 打散热点 | 上线前预分区了吗 |
| 运维 | compaction 限流、分层、定期 major，写限流看 pending 而非 QPS | 压测过 compaction 追赶吗 |

> 如果热点与范围扫描只能保住一个，你会让 row key 保持时间连续以换取扫描局部性，还是加盐打散写入、让扫描改成并发点查？
