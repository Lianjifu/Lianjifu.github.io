# 「文档与代码不一致」清单 · 企智搭 · 管理中枢（DaHub）

> 上游项目：[`Lianjifu/QiZhiDaHubPlatform`](https://github.com/Lianjifu/QiZhiDaHubPlatform)。
> 上游自己的 `README.md` 与 `docs/架构方案.md` 有若干说法与代码不符。**本清单逐条写明：文档怎么说、代码实际怎么做、正文按哪个写。**
> 写新篇目或修订旧篇目前先查这里；凡与文档冲突之处，一律**以代码为准**。
> 表结构、端点与权限点码见 [architecture-facts.md](./architecture-facts.md)，各域机制细节见同目录的四份域底稿。

## 一、枚举字面量：文档写的取值与代码实际接受的取值不同

后端大多数枚举字段是**自由字符串**，没有 `Enum` 校验；真正的枚举约束只落在少数几个字段上。文档里那些括号注释很容易被当成契约抄走。

| 字段 | 文档 / 架构方案 的说法 | 代码实际 | 正文按哪个写 |
| --- | --- | --- | --- |
| `provider_credentials.key_prefix` | 脱敏展示后 6 位 | `mask(secret, 4)`，保留**末 4 位** | 写「末 4 位」 |
| `providers.protocol` | `openai-compatible` / `anthropic-native` | 无枚举约束，默认 `openai-compatible`；前端给 `openai-compatible` / `anthropic` / `custom` | 写「默认 openai-compatible，其余由配置方决定」 |
| `providers.provider_type` | `openai` / `anthropic` / `qwen` / `deepseek` / `glm` / `ollama` / `custom` | **无枚举约束**，自由字符串 | 写「自由字符串」 |
| `routes.target_type` | `model` / `credential` | 默认 `model`，无枚举；前端提示「如 model / virtual_model」 | 按代码写 |
| `fallback_policies.backoff_strategy` | `fixed` / `exponential` | 默认 `fixed`，无枚举；前端给 `fixed` / `linear` / `exponential` | 按代码写 |
| `rate_limit_rules.scope` | `rpm` / `tpm` / `concurrent` / `daily_tokens` | **自由字符串**；前端给 `organization` / `tenant` / `department` / `member` / `api_key` / `route` / `model` / `virtual_model`。**文档那套 rpm/tpm 语义在代码里完全不存在** | 写「自由字符串，限流口径由数据面解释」 |
| `quotas.quota_type` | `tokens` / `requests` / `amount` / `concurrency` | 扣减逻辑**只认** `tokens` / `requests` / `amount`；前端下拉给的是 `token` / `request` / `cost` / `gpu` | 写「只有 tokens / requests / amount 会累加」 |
| `quotas.target_type` | `organization` / `member` / `department` | 扣减**只认** `organization` / `member` / `api_key`；架构方案自身正文也写 api_key，与表注释自相矛盾 | 按代码写，并说明表注释与正文冲突 |
| `quotas.reset_cycle` | `daily` / `monthly` / `never` | `_next_reset` **只实现** `daily`（+1 天）与 `monthly`（+30 天），其余返回空即不再重置；前端给 `daily` / `weekly` / `monthly` / `quarterly` / `yearly` | 写「只有按天与按月会重置」 |
| `quotas.overage_policy` | `block` / `allow` / `notify` | 默认 `notify`；前端下拉是 `notify` / `throttle` / `reject`；**三套词汇，且代码从不消费该字段** | 写「字段已存，暂无行为」 |
| `gateway_instances.status` | `healthy` / `degraded` / `down` | 默认 `healthy`，无枚举；前端给 `healthy` / `draining` / `unhealthy` / `offline` | 按代码写 |
| `gateway_instances` 的 JSON 列名 | `metadata` | **实际列名是 `instance_meta`** | 按代码写 |
| `models.capabilities` | JSON：`chat` / `embedding` / `rerank` / `vision` / `tool_call`（数组语义） | ORM 与 schema 声明为 **dict**；种子写 `{"chat": true, …}`；前端表单提示是数组，照着填会被后端拒 | 写「dict」 |
| `content_reviews.source_type` | `request` / `response` / `tool` | 代码默认 `prompt`，种子全是 `prompt` | 按代码写 |
| `content_reviews.stage` | `input` / `output` | 默认 `pre`，另有 `post` | 按代码写 |
| `content_reviews.risk_level` | `low` / `medium` / `high` | 默认 `low`；被判为高风险的集合是 `high` 与 **`critical`** | 写「含 critical」 |
| `content_reviews.action` | `block` / `warn` / `review` / `pass` | 用 `pass` / `warn` / `block` / `mask` / `replace` | 按代码写 |
| `guardrail_rules.rule_type` | `prompt_injection` / `jailbreak` / `sensitive_word` / `pii` / `topic` | **无枚举校验**；种子写 `keyword` / `pii` / `tool`；`topic` 在代码里从不出现 | 写「自由字符串」 |
| `guardrail_rules.scope` | `input` / `output` / `both` | 默认 `both`；前端字典另含 `prompt` / `response` 两个同义标签 | 按代码写 |
| `guardrail_rules.action` | `block` / `warn` / `mask` / `replace` | 还含 `pass` | 按代码写 |
| `data_policies.policy_type` | `mask` / `backup` / `retention` / `anonymize` | 前端 tip 与种子给的是 `masking` / `retention` / `backup` / `encryption` / `anonymization` | 按代码写 |
| `risk_reports.report_type` | `periodic` / `incident` / `compliance` | 前端 tip 是 `compliance` / `security` / `risk`，种子另出现 `weekly` | 按代码写 |
| `risk_reports.generated_by` | `system` / `member` | 默认 `system`；创建 schema 里没有这个字段，**代码中从无 `member` 的写入路径** | 写「只能是 system」 |
| `audit_logs.actor_type` | `member` / `system` / `api_key` | 只产生 **`member`** 与 **`anonymous`** 两种 | 按代码写 |
| `audit_logs.result` | `success` / `failure` | 只写 **`success`**；失败请求不落审计行，`error_message` 恒为空 | 写「只有成功」 |
| `change_requests.change_type` | `route` / `quota` / `credential` / `apikey` / `plan` | 后端不校验；前端另有 `other`（登记后无法自动执行） | 写「后端不校验」 |

## 二、文档声称有、代码里没有的约束

| 主题 | 文档 / 架构方案 的说法 | 代码实际 | 正文按哪个写 |
| --- | --- | --- | --- |
| `models` 的唯一约束 | 架构方案 §6.3 写有唯一约束 `(provider_id, model_code)` | **数据库没有这个约束**，只有服务层的 SELECT 预检查，存在并发写入的竞态窗口 | 写「服务层预检查，有竞态窗口」 |
| 平台公共厂商与模型 | `providers` / `models` 的 `organization_id` 为空表示平台公共资源 | **没有任何 API 能创建这种行**：`BaseRepository.create` 总是填操作者组织，`ProviderCreate` 也没有 `is_public` 字段 | 写「公共资源只能由种子产生」 |
| `provider_credentials.status` | `active` / `inactive` / `expired` | 无枚举；`expired` 只体现为 `expires_at` 时间戳，无自动状态流转 | 按代码写 |
| 谁执行路由与限流 | 架构方案 §1.2 写明数据面独立执行 | 一致：本仓库**无任何**限流执行、缓存执行、路由选择、熔断状态机代码，相关字段只被序列化进配置快照 | 写「控制面只声明与下发」 |

## 三、README 的措辞比代码走得远

| README 的说法 | 代码实际 | 正文按哪个写 |
| --- | --- | --- |
| 「审计日志记录每一次变更的申请人、审批人、前后值与来源」 | `before` / `after` 两列运行时恒为 `NULL`；`applicant_id` / `approver_id` 是变更申请表上的字段，不进审计日志 | 写「谁在什么时候对哪个资源做了什么」 |
| 「审计使用独立会话，业务事务回滚不影响审计记录——记录『发生过』而不是『成功了』」 | 独立会话属实；但中间件**只记状态码小于 400 的请求**，失败的写操作根本没有审计行，所以「记录发生过」实际等于「记录成功了」 | 写「只覆盖成功的写操作」 |
| 「受管控资源的修改被拒绝」 | 还需补两条：**创建不受管控**（只有改与删被拦）；**删除只对 `route` / `quota` 受控** | 补上这两条 |
| 「用量即成本，额度即闸门」「限流规则、算力额度与缓存策略管住用量」 | 控制面只**计数**不**拦截**：`services/usage.py` 从不比较 `limit_value`，从不读 `overage_policy`。超限只体现在 `used_value > limit_value`，闸门在数据面 | 写「额度在数据面拦截」 |
| 「三层限流：组织 / 成员 / 密钥三个维度独立配额，超限即拒」 | 那三层实际是 `quotas` 的 `target_type`，不是限流规则；「超限即拒」在控制面没有任何实现 | 按代码写 |
| 「路由规则：按模型 / 组织 / 优先级匹配」 | `match_conditions` 是自由 JSON，无解析器；`priority` 只是整数列 | 按代码写 |
| 前端页文案「限流规则：超出阈值直接拒绝」 | 控制面不做拒绝 | 按代码写 |

## 四、数字类：哪些能引用，哪些不能

| 文档声明 | 实测 | 正文按哪个写 |
| --- | --- | --- |
| README「OpenAPI 108 条对外路径」 / 架构方案「106 条路径」 | 两份文档自相矛盾。静态重数：27 个 CRUD 资源 + 手写路由 29 个 + `public` 2 个，约 88 条不同路径、约 160 个「路径 + 方法」操作 | **不要写路径总数** |
| 架构方案「103 项断言全通过」 | 与 `docs/种子数据与测试方案.md` 的「105 → 170 项」冲突 | 不引用这个数字 |
| 「控制台 38 个页面」 | 属实：菜单叶子 38 项；`views/` 下 39 个非组件 `.vue`，多出的是登录页 | 可以写 |
| 「十个业务域合计 38 个实体」 | 属实 | 可以写 |
| 「概览 1 表 / 观测与成本 3 表」 | 属实 | 可以写 |
| 「68 个权限点」 | 属实 | 可以写 |

## 五、领域语义：机制写对了，但边界不一样

| 文档声明 | 代码实际 | 正文按哪个写 |
| --- | --- | --- |
| 「按 `request_id` 幂等去重，重复投递不重复入库」 | 只对**跨批次**重复成立；同一批次内出现两条相同 `request_id` 会撞唯一约束，整批 500，且不会被计入 `duplicated` | 写「跨批次幂等」 |
| 「入库即算：去重 → 用量 → 单价算成本 → 三维度扣额度，一条链路不出事务」 | 三维度与同事务属实；「去重」仅对已入库记录有效 | 按代码写 |
| 「模型目录的对外计价单价是成本计算的唯一依据」 | 属实；但模型找不到时按**零价静默计**，不报错 | 可以写，并补上这一条 |
| 「三张账本同源」 | `calls().cached_tokens` 来自 `usage_records`（按天粒度），`cost().total_amount` 来自 `cost_records.amount`，而 `cost().by_member` 来自 `usage_records.billed_amount` —— **同一接口内混用两张表**，两者不必相等 | 写「同源，但取数路径不同」 |
| 「P95 / P99 延迟」 | `order_by(latency_ms).limit(5000)` 取的是**延迟最小的 5000 条**，不是随机或最近 5000 条，分位数系统性偏低；观测与告警两个域同此模式 | 写「按延迟升序取前 5000 条算分位」 |
| 「同一时间桶内同一规则的未关闭告警不重复产生」 | 去重查询只排除 `status IN ("open","acked")`，**`silenced` 的告警不阻止同指纹新告警** | 按代码写 |
| 「告警规则按指标窗口求值，命中即生成告警并投递」 | 六类指标里三类的窗口语义不同：`cost` 按天过滤（`duration_seconds` 对它无效）、`quota` 完全忽略窗口只看当前水位、`latency_p95` 取最小样本 | 写「六类指标里三类的窗口语义不同」 |
| 「告警可在概览中心确认或静默」 | 属实；但静默**不抑制**同指纹告警再产生；规则的 `silence_window_minutes` 从未被使用；`ack` 的 `comment` 被丢弃 | 按代码写 |
| 「概览只做跨域只读聚合，不写任何业务表（除 `alerts` 的确认 / 静默状态）」 | 属实 | 可以写 |
| 「配置版本号 `config_version++`」/ MQ 推送 | 实现是六张参与下发表的 `max(updated_at)` 时间戳，**不是自增计数器**；改模型目录、厂商凭证、缓存策略不会推进版本号 | 按代码写 |
| 「成本记录 `usage_record_id`」 | 字段存在，但**全代码库无任何写入路径，恒为 NULL** | 按代码写 |
| 「`cost_records.cost_type` = `token` / `extra_fee` / `storage`」 | 代码只写 `token` | 按代码写 |
| 「`billing_status` = `unbilled` / `billed` / `settled`」 | 代码只出现 `unbilled` 与 `billed`，**`settled` 无写入路径** | 按代码写 |
| 「告警规则的 `channel_ids` 与 `notify_target`」 | **从未被求值逻辑读取**；外部渠道投递由通知模块按自身规则决定 | 写「字段已存但无读者」 |
| 「变更申请带 before / after 快照，apply 写 after，revert 用 before 回滚」 | 一致，但未提：字段级覆盖、禁写字段白名单、凭证密文重加密并重算脱敏前缀、空快照静默跳过但状态仍推进、目标按主键取且**不带租户过滤** | 按代码写，并补足这五条 |
| 「厂商凭证与开放平台密钥的 `DELETE`（吊销）不受管控」 | 一致 | 可以写 |
| 「`route` / `quota` 的 `DELETE` 受管控」 | 一致 | 可以写 |
| 「护栏规则、内容审核与数据合规策略拦截风险」 | **数据合规策略不拦截任何东西**（纯登记元数据，不自动脱敏、不自动备份、不自动过期删除，也不在配置快照里）；护栏只在数据面执行 | 写「数据策略目前只是登记」 |
| 「`content-reviews` 是 CRUD」 | 只有读、删与人工复核，**没有创建与更新接口** | 按代码写 |
| 「风险报告可生成」 | **没有生成动作**，只能手工创建；`generated_by` 无法指定 | 按代码写 |

## 六、明确不要写进正文的六条

1. **不要写具体路径总数**（108 / 106 / 实测 88 都不权威，口径不同且文档互斥）。
2. **不要写「额度超限会被拦截 / block」** —— 控制面代码里没有这个分支。
3. **不要写「静默期内不再提醒」** —— 只有指纹去重，且 `silenced` 不参与去重。
4. **不要写「告警会自动恢复 / 关闭」** —— `resolved_at` 在告警链路中从不写入。
5. **不要写「批次内重复 `request_id` 会被去重」** —— 会撞唯一约束导致整批失败。
6. **不要把 `overage_policy` / `quota_type` / `reset_cycle` 的取值集合当成后端契约** —— 后端是自由字符串，只有 `usage.py` 里硬编码的 `tokens` / `requests` / `amount` 与 `daily` / `monthly` 有效。

## 七、代码级事实里容易被写过头的地方

这些不是「文档写错」，而是「代码里的行为比直觉更窄」，正文提到时要照实写。

| 事实 | 表现 |
| --- | --- |
| 控制面不执行护栏 | 判定完全由数据面做；控制面连 `rule_type` / `action` / `severity` 的合法性都不校验，也不解释 `pattern` |
| 额度与限流不在控制面生效 | 只累加 `used_value`；`used_value` 可以无限超过 `limit_value` |
| 网关实例的写权限沿用读权限点 | 有 `traffic:instance:read` 就能改网关实例，包括改健康状态 |
| 网关实例表跨租户可见 | `GatewayInstanceService.force_cross_tenant = True` |
| 算力额度列表不支持关键词搜索 | `QuotaService.search_fields = ()` |
| 灰度状态可任意跳转 | `change_status` 没有状态机，`finished → running` 合法 |
| 虚拟模型可绕过发布校验 | `VirtualModelUpdate.status` 直接允许写 `published`，跳过「必须绑定默认路由」检查 |
| 通知收件人可能跨组织 | `member_ids_with_permission` 只按权限点与成员状态过滤，**没有组织条件** |
| 内容审核记录可跨租户写入 | 数据面回传时 `organization_id` 由回传方指定 |
| 变更执行的目标按主键取 | `_write_snapshot` 不带租户条件 |
| 审计是 best-effort | 写审计失败只记日志，不抛错，不影响业务响应 |
| 人工复核备注不落库 | `ContentReviewDecision.comment` 在 schema 里有，`decide()` 不收 |
| 部门路径只重算本部门 | `_refresh_path` 只改被移动部门自身的 `path`，没有第二处改写子树路径的代码 |
| 批量导入成员没有整体事务 | 逐条创建 |
| 续费按 30 天一个月累加 | 年付订阅续 12 个月即 360 天 |
| 渠道的「测试」不真的投递 | 只登记测试时间与配置有效性 |
