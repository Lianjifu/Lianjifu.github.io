---
title: 走进 Bigtable 的 LSM-Tree
desc: 顺序时间戳把 20 万 QPS 压进一个 tablet，compaction 追不上导致写停滞，删掉的数据三个月还占着磁盘：LSM 的三重放大一次讲清。
---


> **引言**：集群扩容那天，写入 QPS 从 20 万涨到 22 万，按容量算绰绰有余。半小时后写请求开始排队，日志里出现 write stall；同时点查 P99 从 18ms 涨到 300ms。运维先加 TabletServer，没用；再换更快的磁盘，也没用。真正的问题在后台：compaction 队列积压了 1.7TB，它追不上前台写入。
>
> 同一套集群还有两个老问题。row key 用时间戳前缀，新写入全落在最后一个 tablet，20 万 QPS 实际只用了 1% 的分片；删除操作只写墓碑，三个月前的数据还占着磁盘，空间使用率只涨不降。三件事是同一个设计的三个面：LSM 把随机写变成顺序写，代价是写放大、读放大与空间放大，而这三笔账必须有人去还。
>
> 这一篇按那次排查的顺序写：先看现场，再看第一版为什么把「写得快」当成了「写得好」，然后一次只解一个瓶颈，最后把写入、读取、compaction 与 row key 设计拼回一张图。

### 13.1 事故现场：写入很快，直到 compaction 追不上

先看量级。数据 100TB，1000 亿行，单行 1KB，三副本约 300TB；写入峰值 20 万 QPS，读取峰值 50 万 QPS；tablet 约 1GB，共约 10 万个；点查 P99 目标小于 20ms，写入 P99 小于 10ms，compaction 滞后小于 1 小时。

第一版把 Bigtable 当成一个「写得很快的宽表」：row key 用时间戳前缀，写入直接 `Put`，删除直接 `Delete`，列族按业务名词建了十几个，没有 TTL，也没有监控 compaction 队列。

它在三个地方同时出问题。顺序 row key 把写入压到最后一个 tablet，单 tablet 打满而集群其余部分闲着；compaction 追不上写入，写放大 5 到 10 倍，磁盘带宽被后台任务吃光，前台开始 stall；删除只写墓碑，没有 major compaction，空间膨胀到账单对不上。

Bigtable 最贵的成本是 compaction，不是存储。300TB 副本是明账，可以对着账单核；5 到 10 倍写放大是暗账，随写入速率线性放大，而磁盘 IO 是共享的那一份。判断一个集群健不健康，看的不是能不能写进去，而是 compaction 跟不跟得上。

| 维度 | 这一题的答案 |
|---|---|
| 谁买单 | 在线业务、数据平台、搜索推荐与 SRE 四方；省下来的是「顺序写」，100TB 宽表按 B+ 树随机写落盘，20 万 QPS 就是 20 万次随机写 |
| 买的是什么 | 100TB 与 1000 亿行的海量稀疏数据、按 row key 的点查、column family 与 qualifier 支撑的宽表、timestamp 与 TTL 支撑的多版本 |
| 为什么不能只用 MySQL | MySQL 是 B+ 树随机写、强 ACID、丰富二级索引；Bigtable 只有 row key 一个有序索引、单行原子。100TB、20 万 QPS 写入，单机 MySQL 的随机写撑不住 |
| 为什么不能只用现成开源方案 | HBase 是 Bigtable 的开源实现，Cassandra 是去中心 LSM，RocksDB 是嵌入式 LSM。选型判据只有两条：要不要 join 与事务，读多还是写多 |
| 成本结构 | 存储最大，compaction IO 次之，读 IO 与网络居中；compaction 消耗的磁盘带宽是写入带宽的 5 到 10 倍 |
| 供给约束 | compaction 带宽与磁盘 IO 决定写入上限，SSTable 层数决定读取上限；扩容十倍第一个坏的是 compaction |
| 失败形态 | 退化成只能 append 的日志库，或谁都能全表扫描的宽表 |

系统边界要划清：数据模型、tablet 分片、LSM 读写与 compaction、Master 调度与负载均衡、Bloom、索引与缓存、单行原子与版本在范围内；底层 GFS 实现、操作系统页缓存、网络硬件、上层 SQL 引擎、跨行事务在范围外。

### 13.2 第一版为什么不行：把写得快当成了写得好

第一版的四个假设，后来全被证伪。

**假设一：row key 用时间戳前缀最自然。** 把 20 万 QPS 写入按时间戳前缀打进 tablet，写入只落到一个 tablet 上，热点被放大。必须用加盐、哈希前缀或反转时间戳打散。

**假设二：Bloom Filter 能减少读 IO，所以层数不用管。** Bloom 能跳过「一定不存在」的 SSTable，挡不住「确实存在却分散在多层」的读放大，后者只能靠层级裁剪与 major compaction。以 n 等于 100 万、m 等于 1000 万、k 等于 7 为例，误判率约 0.8%，位数组约 1.25MB；它能解决不存在，解决不了层数。

**假设三：删除就是删除，空间会自己降。** 删除只写入墓碑，空间不会自动回收；必须 TTL 加定期 major compaction。删除在 LSM 里是写一条新记录，不是释放空间。

**假设四：Bigtable 有索引，按标签查应该能查。** 只有 row key 是有序索引，二级索引要应用维护 `index:field:value` 到 `row_key` 的表，并保证与主表最终一致。

Bigtable 的核心矛盾，是用顺序写换写入吞吐，同时把成本转移到 compaction、读合并与空间占用。它没有消除随机写，只是把随机写从写入路径挪到了后台合并路径。

```
写放大：一次写被 compaction 重写多次 → 磁盘带宽与寿命
热点放大：顺序 row key 集中写入     → 单 tablet 打满
多版本放大：历史版本与墓碑堆积       → 空间膨胀、读变慢
```

由此得到六条原则：row key 即分区与索引，设计前缀时同时兼顾均匀与范围扫描；写路径只追加，WAL 加 MemTable，避免原地随机写；读路径少 IO，Bloom、稀疏索引、块缓存、层级裁剪；后台 compaction 可控，限速、分层、避开高峰；列族按访问模式划分，减少无关 IO；接受放大、度量放大，把写、读、空间放大纳入指标。

### 13.3 演进：一次只解一个瓶颈

改造按 row key 热点、读放大、compaction、墓碑与空间、二级索引的顺序推进。每一轮只改一个瓶颈，改完压测，再决定下一轮。

#### 13.3.1 4S 总览

```
Scenario 定数据量、读写比、row key 访问模式、延迟
   → Service 定 Master、TabletServer、Chubby、GFS 的边界
      → Storage 定 WAL、MemTable、SSTable、tablet 的存储
         → Scale 定分片、分裂、compaction、缓存与限流
```

#### 13.3.2 场景与规模

| 维度 | 数值 |
|---|---|
| 数据量 | 100TB |
| 行数 | 1000 亿 |
| 单行大小 | 1KB |
| 写入峰值 | 20 万 QPS |
| 读取峰值 | 50 万 QPS |
| tablet 大小 | 1GB 左右 |
| tablet 数 | 约 10 万 |
| 副本 | 3 |

场景里最容易被低估的是 row key 的访问模式。数据量和 QPS 只决定集群规模，row key 决定这些规模能不能被均匀用上；一个顺序前缀就能把 20 万 QPS 压到一个 tablet 上，集群再大也没有用。

#### 13.3.3 服务与接口

| 服务 | 职责 | 同步或异步 |
|---|---|---|
| Master | 元数据、tablet 分配、负载均衡、schema | 同步 |
| Tablet Server | 管理 tablet 读写 | 同步 |
| Chubby | 锁、选主、元数据根 | 同步 |
| GFS | 持久化 WAL 与 SSTable | 同步 |
| Compaction Service | 后台合并 | 异步 |
| Bloom Service | 过滤器构建与查询 | 本地 |

核心 API 只有六类：点查、写入、删除、范围扫描、建表与列族、分裂 tablet。

#### 13.3.4 数据模型

| 数据 | 存储 | 关键设计 |
|---|---|---|
| WAL | GFS | 顺序追加、多副本 |
| MemTable | 内存 | 跳表或红黑树 |
| SSTable | GFS | 有序、不可变 |
| Tablet 元数据 | Chubby 或 Master | 根表 |
| Bloom | SSTable 附属 | 位数组 |
| 稀疏索引 | SSTable 内 | 块起始 key |

#### 13.3.5 扩展与兜底

| 维度 | 手段 | 触发条件 |
|---|---|---|
| 分片 | tablet 分裂 | 单 tablet 过大 |
| 负载 | Master 迁移 tablet | 热点或不均 |
| 写 | 批量、限流 | compaction 落后 |
| 读 | Bloom、缓存、副本 | 读放大 |
| 空间 | TTL、major compaction | 墓碑堆积 |
| 降级 | 限流、只读 | 故障 |

#### 13.3.6 架构

```
Client
  → Master（元数据、tablet 分配、负载均衡、schema）
  → Tablet Server（管理 tablet：row range）
      ├→ MemTable（内存，跳表或红黑树）
      ├→ WAL（GFS，顺序追加）
      └→ SSTable（GFS，不可变有序）
  → Chubby（锁、选主、元数据根）
```

数据面与控制面是分开的。Master 只回答「这个 row 在哪个 tablet」，真正的读写由客户端直接发给 Tablet Server；Master 挂掉时已有 tablet 仍可读写，受影响的是新 tablet 的分配与迁移。

#### 13.3.7 数据模型与一个具体例子

数据模型是 `(row_key, column_family:qualifier, timestamp) → value`。row key 按字典序全局有序，column family 是访问控制与局部性单位，timestamp 支撑多版本。它适合海量稀疏宽表与按 row key 的读写，不适合复杂 join。

一个具体例子：`row_key = com.google/www/2026-11-22#abc`，column family 为 `anchor`、`contents`，qualifier 为 `cnn.com`，timestamp 记录版本。同一 row 的不同 qualifier 可以稀疏存在，不需要预留列。

#### 13.3.8 组件职责与 Master-Slave

Master 不参与数据面读写，只做元数据与调度，避免自身成为吞吐瓶颈。Tablet 的分裂与迁移由 Master 决定；Tablet Server 故障后，Master 把它负责的 tablet 重新分配。Chubby 负责选主与锁，避免出现双 Master。

Bigtable、HBase、Cassandra 都用 LSM；MySQL 用 B+ 树，读优化更好、写放大更低，但随机写吞吐不同。选型不要看「哪个更先进」，要看访问模式。

#### 13.3.9 LSM 写路径

写操作先顺序追加 WAL，保证崩溃恢复；再写入内存中的 MemTable，通常用跳表或红黑树，支持有序遍历与并发读写。MemTable 达到阈值后转为只读，后台线程顺序刷写成不可变 SSTable，并生成新的活跃 MemTable 与 WAL。

更新与删除在 LSM 里表现为写入新版本或写入墓碑，同一个 key 可能分散在多个 SSTable。后台通过 minor 与 major compaction 归并，清理过期、被覆盖的数据与墓碑，回收空间并降低读放大。写路径只有追加，没有原地更新，这是 LSM 把随机写变顺序写的全部机制。

#### 13.3.10 LSM 读路径

读操作依次检查活跃 MemTable、只读 MemTable 与各层 SSTable，通常从新到旧。Block Cache 缓存热数据块；Sparse Index 在 SSTable 内按块记录起始 key 与偏移，先二分定位块再读磁盘；Bloom Filter 回答「一定不存在」或「可能存在」，返回「一定不存在」时直接跳过该 SSTable，减少无效随机 IO。

读放大的来源是层数：一次点查可能要查多个 SSTable，每层都可能有一次 IO。Bloom 只能挡住「本来就不存在」的 key，挡不住「确实存在但分散在多层」的合并成本；后者只能靠层级裁剪、major compaction 与缓存。

#### 13.3.11 Bloom Filter 原理

Bloom 由 m 位 bit 数组与 k 个哈希函数组成。插入时把 k 个位置置 1；查询时全为 1 才「可能存在」。它没有假阴性、有假阳性；标准 Bloom 不支持删除，counting Bloom 可以。误判率近似 `(1 - e^(-kn/m))^k`，需要按数据量设计 m 与 k。

以 n 等于 100 万、m 等于 1000 万、k 等于 7 为例，误判率约 0.8%，位数组约 1.25MB。它适合 SSTable 查找、缓存穿透与 URL 去重这类「先排除不存在」的场景。

#### 13.3.12 Row Key 设计

row key 同时决定分区与索引。纯时间戳前缀会把写入压到最后一个 tablet，形成热点；可用 `salt + timestamp`、哈希前缀或反转时间戳打散。把经常一起查询的数据放在相邻 row key，能提升范围扫描的局部性；但加盐会让范围扫描变难，这是均匀与局部性之间的取舍。

设计前缀时要同时回答两个问题：写入是否均匀落到所有 tablet，以及主要查询是点查还是范围扫描。只回答一个，另一个一定在事故里补课。

#### 13.3.13 Column Family 与局部性

column family 是访问控制与局部性单位。同一 CF 的数据存在一起，减少无关 IO；CF 不宜过多，否则 compaction 与内存开销上升。列限定符可以动态增加，适合稀疏宽表。按访问模式划分 CF，而不是按业务名词划分，是这一节唯一需要记住的规则。

#### 13.3.14 Tablet 分裂、迁移与负载均衡

tablet 按 row range 划分，过大时分裂；Master 根据负载迁移 tablet，避免热点；Tablet Server 故障后，Master 重新分配其 tablet。分裂与迁移会短暂增加延迟，需要限速与错峰。预分区能避免「上线即热点」，但分区数超过实际需要会增加 Master 的元数据负担。

#### 13.3.15 二级索引

Bigtable 只有 row key 一个有序索引。需要按其他字段查询时，应用维护 `index:field:value` 到 `row_key` 的索引表；索引表同样要防热点，并保证与主表最终一致。常见做法是同事务写入或异步补偿，再用对账任务修正偏差。

#### 13.3.16 Compaction 与三大放大效应

| 放大类型 | 来源 | 缓解 |
|---|---|---|
| 写放大 | WAL、刷盘、多次 compaction 重写 | 分层或分级 compaction、控制层数 |
| 读放大 | 点查或范围查需检查多个 SSTable | Bloom Filter、稀疏索引、层级裁剪 |
| 空间放大 | 未合并的历史版本与墓碑 | 定期 major compaction、TTL |

写放大是 LSM 的固有成本：写入只追加 WAL 与 MemTable，代价是 compaction 反复重写 SSTable。读放大来自多层合并，空间放大来自版本与墓碑。三者不能同时压到最低，分层策略本质上是在三者之间分配预算。

#### 13.3.17 一致性与多版本

单行读写原子；跨行事务通常不支持或代价高。timestamp 支持多版本，读取可取最新或指定版本；TTL 控制历史保留，墓碑在 compaction 后回收。副本通过底层文件系统保证持久性。需要跨行事务的场景，应该在选型阶段换数据库，而不是在 Bigtable 上模拟事务。

#### 13.3.18 LSM 与 B+ Tree

| 维度 | LSM | B+ Tree |
|---|---|---|
| 写 | 顺序追加，写快 | 原地更新，随机写 |
| 读 | 多层合并，读放大 | 树高固定，读稳定 |
| 空间 | 版本与墓碑放大 | 碎片较少 |
| 适合 | 写多、海量 | 读多、事务 |

#### 13.3.19 事件、原因码与可观测

统一事件 Envelope 带 `trace_id`、`table`、`tablet_id`、`row_key_hash`、`op`、`latency_ms`、`bytes`、`level`、`compaction_id`、`reason_code`、`degraded`。

核心事件按阶段分：读写有 `get.served`、`put.applied`、`scan.timeout`；tablet 有 `tablet.split`、`tablet.migrated`、`tablet.offline`；LSM 有 `memtable.flush`、`compaction.started`、`compaction.completed`；异常有 `hotspot.detected`、`bloom.false_positive`、`tombstone.backlog`。

原因码按前缀分组：`ROW_*` 行问题，`TAB_*` tablet 问题，`LSM_*` LSM 问题，`AUTH_*` 权限。原因码让「写为什么停了」变成可分类查询。

#### 13.3.20 容量估算

| 指标 | 计算 | 结果 |
|---|---|---|
| 原始数据 | 1000 亿 × 1KB | 约 100TB |
| 含副本 | 100TB × 3 | 约 300TB |
| tablet 数 | 100TB ÷ 1GB | 约 10 万 |
| 写入带宽 | 20 万 × 1KB | 约 200MB 每秒 |
| 读取带宽 | 50 万 × 1KB | 约 500MB 每秒 |
| MemTable 阈值 | 128MB | 每 tablet |
| Bloom 内存 | 1000 万位对 100 万 key | 约 1.25MB |
| compaction 放大 | 约 5 到 10 倍 | 视层数 |

写入瓶颈在 compaction 与磁盘带宽，读瓶颈在层数与缓存命中。这两个瓶颈都不在「能不能写进去」，而在「写进去之后能不能持续」。

### 13.4 最后落成的写法：把 compaction 当成一等公民

#### 13.4.1 端到端链路

```
客户端
  → Master（定位 tablet）
  → Tablet Server
      ├→ 写：WAL → MemTable →（满）flush SSTable → compaction
      └→ 读：MemTable → Bloom → 稀疏索引 → SSTable → 合并
  → Chubby（元数据根、选主）
  → GFS（持久化）
```

#### 13.4.2 Row Key 与 Schema 护栏

避免纯时间戳前缀，用加盐、哈希或时间反转；限制单行大小，避免超大 row；列族按访问模式划分，数量受控；预分区，避免上线即热点。加盐不是默认动作，只在写入热点确实存在时使用，否则会牺牲范围扫描的局部性。

#### 13.4.3 写路径护栏

WAL 落盘后再确认；MemTable 阈值与 flush 并发可配；写入限流，防止 compaction 追不上；批量写提升吞吐，但控制单批大小。写入限流的触发条件不是 QPS 到顶，而是 pending compaction 超过阈值。

#### 13.4.4 读路径护栏

Bloom 参数按数据量设计；监控块缓存命中率；限制扫描范围与超时；热点 row 加缓存或拆分。全表扫描必须被网关层拒绝，而不是靠调用方自觉。

#### 13.4.5 Compaction 护栏

分层 compaction，控制层数与放大；限速，避开业务高峰；监控 pending compaction 与写停滞；定期 major，清理墓碑。compaction 的目标不是「尽快跑完」，而是「让前台写入永远不 stall」。

#### 13.4.6 Tablet 与 Master 护栏

预分区与分裂限速；Master 选主与快速切换；Tablet 迁移错峰；监控热点 tablet 与离线 tablet。

#### 13.4.7 降级与熔断

| 依赖或环节 | 故障 | 策略 | 降级动作 |
|---|---|---|---|
| Master | 故障 | 选主 | 已有 tablet 继续读写 |
| Tablet Server | 故障 | 重分配 | 短暂不可用 |
| GFS | 慢或故障 | 重试 | 限流、只读 |
| Compaction | 落后 | 限流 | 降低写入 |
| 读 | 过载 | 限流 | 走缓存、降级扫描 |

#### 13.4.8 观测与压测

观测分五组：延迟看读写 P99、扫描耗时；吞吐看 QPS、带宽；LSM 看 flush、compaction、stall；tablet 看数量、热点、分裂；空间看使用率、墓碑、版本数。

压测覆盖顺序 row key 热点、写入洪峰与 compaction 追赶、大范围扫描、tablet 分裂与迁移、Master 切换。compaction 追赶压测必须单独做，它决定的是持续写入能力，不是瞬时峰值。

#### 13.4.9 上线检查：十个问题

1. row key 避免顺序热点了吗？
2. 单行大小与列族受控吗？
3. 预分区了吗？
4. WAL 先落盘再确认吗？
5. Bloom 参数按数据量设计了吗？
6. compaction 限速、分层了吗？
7. 监控写停滞与墓碑了吗？
8. 二级索引如何保持一致？
9. Master 与 TabletServer 故障演练过吗？
10. 压测过热区与扫描吗？

### 13.5 放回线上走一遍

#### 13.5.1 案例：设计用户画像宽表

需求是按用户读写、列很多且稀疏、需要多版本。row key 用 `hash(user_id) + user_id` 打散热点；列族分为 `profile` 基本信息、`behavior` 行为特征、`model` 模型分；写入走 WAL、MemTable、flush，批量导入；点查走 Bloom 与缓存，按用户前缀扫描；版本用 timestamp 加 TTL，保留最近 N 版；按标签查询时维护倒排索引表。

常见失败有三种：用 `user_id` 直接做前缀，大用户形成热点；列族过多，IO 放大；不做 TTL，空间膨胀。

这套设计验证了四条假设，其中三条被证伪：

| 假设 | 结果 |
|---|---|
| row key 用时间戳前缀最自然 | 证伪：写入集中在一个 tablet，热点被放大；必须加盐或反转时间戳 |
| Bloom Filter 能减少读 IO，所以层数不用管 | 证实但结论有限：Bloom 能跳过「一定不存在」的 SSTable，挡不住「确实存在却分散在多层」的读放大 |
| 删除就是删除，空间会自己降 | 证伪：删除只写入墓碑，空间不会自动回收；必须 TTL 加定期 major compaction |
| Bigtable 有索引，按标签查应该能查 | 证伪：只有 row key 是有序索引，二级索引要应用维护并保证最终一致 |

#### 13.5.2 变体 A：顺序时间戳热点

写入集中在一个 tablet，定位到 row key 以时间戳开头。处置是改用 `salt + timestamp` 或反转时间戳，把写入打散到多个 tablet；护栏是热点检测与预分区。加盐会牺牲范围扫描的局部性，因此只在写入热点确实存在时使用。

#### 13.5.3 变体 B：读放大

点查 P99 升高、磁盘 IO 高，定位到 SSTable 层数多或 Bloom 失效。处置是调整 Bloom 参数、增加块缓存、做 major compaction 降低层数；护栏是读放大指标与层数监控。Bloom 只能解决「不存在」的读，层数问题必须靠合并解决。

#### 13.5.4 变体 C：墓碑与空间放大

删除后空间不降，定位到墓碑未 compaction。处置是加 TTL、定期 major compaction；护栏是墓碑数量与空间放大监控。删除在 LSM 里是写一条墓碑，不是释放空间；没有 compaction，墓碑会一直占着磁盘。

#### 13.5.5 变体 D：二级索引一致性

按标签查询结果缺失，定位到索引表与主表写入不同步。处置是同事务写入或异步补偿，再用对账任务修正偏差；护栏是索引延迟监控。二级索引不是数据库内置能力，一致性由应用负责。

#### 13.5.6 故障与兜底

| 故障 | 影响 | 兜底 |
|---|---|---|
| Master 宕机 | 无法分配新 tablet | 选主，已有读写继续 |
| Tablet Server 宕机 | 部分 tablet 不可用 | 重分配、副本恢复 |
| GFS 慢 | 写入延迟 | 重试、限流 |
| compaction 落后 | 读放大、写停滞 | 限流写入、扩容 |
| 热点 tablet | 单点过载 | 分裂、迁移、加盐 |
| 墓碑堆积 | 空间膨胀 | major compaction |

#### 13.5.7 扩容十倍，哪里先坏

| 顺序 | 先坏的点 | 现象 | 对策 |
|---|---|---|---|
| 1 | compaction | 写停滞、读放大 | 分层、限速、扩容 |
| 2 | 磁盘带宽 | 写入延迟 | 增加节点、压缩 |
| 3 | tablet 数 | Master 压力 | 调大 tablet、分区 |
| 4 | 热点 | 单 tablet 满 | 加盐、预分区 |
| 5 | 读缓存 | 命中率下降 | 扩缓存、Bloom |
| 6 | 二级索引 | 写放大 | 异步、批量 |

#### 13.5.8 取舍复盘

| 决策 | 代价 | 收益 | 重新评估条件 |
|---|---|---|---|
| LSM | 读写与空间放大 | 写吞吐高 | 读多可换 B+ 树 |
| 单行原子 | 无跨行事务 | 简单高可用 | 资金场景换库 |
| row key 加盐 | 范围扫描变难 | 打散热点 | 范围查询为主可组合前缀 |
| 多版本 | 空间成本 | 历史可查 | 用 TTL 控制 |
| 二级索引应用维护 | 一致性复杂 | 多维查询 | 查询少可扫描 |
| 预分区 | 规划成本 | 避免上线热点 | 数据量小可自动 |

### 13.6 复盘：哪些账当时没算

#### 13.6.1 演进路线

| 阶段 | 形态 | 触发条件 | 关键改造 |
|---|---|---|---|
| L0 | 单机 KV 或宽表 | 起步 | 本地存储 |
| L1 | 分片加 LSM | 数据增长 | WAL、MemTable、SSTable |
| L2 | Master 调度 | 多节点 | tablet 分配 |
| L3 | 高可用 | 单点 | 选主、副本 |
| L4 | 多租户与自动分裂 | 规模 | 预分区、迁移 |
| L5 | 全球多区域 | 全球化 | 多副本、就近读 |

#### 13.6.2 指标体系

延迟看读写 P99；吞吐看 QPS、带宽；LSM 看 flush、compaction、stall；tablet 看热点、分裂、迁移；空间看放大、墓碑。

#### 13.6.3 评测与演练

热点 row key 压测；compaction 追赶演练；tablet 分裂与迁移演练；Master 切换；大范围扫描与超时。

#### 13.6.4 成本优化

压缩用 Snappy 或 Zstd；TTL 与版本数限制；分层 compaction，控制写放大；冷数据归档到对象存储。成本优化不能把耐久性和读延迟一起优化掉。

#### 13.6.5 方案对比

| 方案 | 核心 | 适用 |
|---|---|---|
| Bigtable | 稀疏宽表加 LSM | 海量写、按 row key |
| HBase | 开源 Bigtable | Hadoop 生态 |
| Cassandra | 去中心 LSM | 多写、高可用 |
| RocksDB | 嵌入式 LSM | 本地存储引擎 |
| MySQL | B+ 树 | 事务、join |

#### 13.6.6 常见误区

三类风险要在三个地方兜。会出事故的风险，例如顺序 row key 把写入压到一个 tablet、compaction 落后引发写停滞、无范围限制的全表 Scan，要兜在护栏与降级矩阵里，靠事前拦截。会算错钱的风险，例如漏算三倍副本、漏算 compaction 写放大、按 128MB MemTable 估完不管 SSTable 层数，要兜在容量估算与指标体系里，靠事后发现。会答错题的风险，例如时间戳做前缀、把 Bigtable 当关系库、列族越多越好、忽略 compaction、Bloom 参数随意、删除立即回收、全表扫描、跨行事务，要靠认知纠偏。

这一题最常见的误区有十条：时间戳做前缀；把 Bigtable 当关系库；列族越多越好；忽略 compaction；Bloom 参数随意；删除立即回收；大 row；全表扫描；跨行事务；不预分区。

#### 13.6.7 几个绕不过去的问题

为什么 Bigtable 写入快？WAL 顺序追加加 MemTable 内存写，后台批量 flush 与 compaction，把随机写转成顺序写。数据模型是什么？稀疏、分布式、持久化的多维排序 Map。LSM 读路径？MemTable、Bloom、稀疏索引、SSTable、合并。Bloom 能删除吗？标准 Bloom 不能，counting Bloom 可以。Bloom 误判率怎么算？`(1 - e^(-kn/m))^k`。row key 如何防热点？加盐、哈希前缀、时间反转。二级索引怎么做？应用维护索引表。三大放大是什么？写放大、读放大、空间放大。如何缓解写放大？分层 compaction、控制层数、限速。Master 做什么？元数据、tablet 分配、负载均衡、schema，不碰数据面。Tablet Server 故障怎么办？Master 重新分配 tablet。LSM 与 B+ 树怎么选？写多用 LSM，读多或事务用 B+ 树。

#### 13.6.8 把这一篇压成一页

模型与写路径：Bigtable 等于稀疏有序多维 Map 加 tablet 加 LSM 加 GFS 与 Chubby；模型是 `(row_key, cf:qualifier, timestamp)` 到 value；写是 WAL、MemTable、flush SSTable、compaction。

读路径与索引：读是 MemTable、Bloom、稀疏索引、SSTable、合并；Bloom 无假阴性、有假阳性，误判率 `(1-e^(-kn/m))^k`；row key 加盐、哈希、时间反转，相邻键提升局部性。

放大与运维：三大放大是写、读、空间，靠分层 compaction、Bloom、TTL 缓解；Master 不碰数据面，Tablet Server 故障重分配；只有 row key 索引，二级索引应用维护；写多选 LSM，读多或事务选 B+ 树。

> **总结**：LSM 不是「让写变快」，是「把写的成本推迟到后台」。推迟不等于消失，compaction 追不上时，写停滞、读放大、空间膨胀会一起回来。判断这套系统健不健康，看的不是峰值写入，而是后台队列有没有被欠账。

如果让你重做这张宽表，你会先解决 row key 热点，还是先解决 compaction 欠账？你遇到过最难受的一次空间膨胀是什么形态？欢迎留言，我挑几个典型的补进巡检清单。
