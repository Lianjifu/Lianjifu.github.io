# 事实底稿 · 企智搭 · 管理中枢（DaHub）

这四份底稿（另加两份汇总）记录的是**「企智搭 · 管理中枢产品设计手记」专题的取材依据**：上游项目
[`Lianjifu/QiZhiDaHubPlatform`](https://github.com/Lianjifu/QiZhiDaHubPlatform) 的真实表结构、端点、
权限点码与领域规则。

专题正文里的每一个数字、字段名、枚举字面量、接口路径与权限点码，都应当能在这些文件里查到；
**查不到的就是仓库里没有的，不要写进正文。**

## 为什么要有这份目录

上游项目自己的 `README.md` 与 `docs/架构方案.md` 是对外介绍材料，其中有若干说法与代码不符——
最要紧的一处是「额度超限即拒」与「审计记录前后值」，照抄会让专题出现硬伤。
`doc-code-divergences.md` 把这些出入逐条列出来，并写明正文该按哪个说法写。

只留正文、不留底稿，下次有人照着上游 README 写，就会把错的事实再写一遍。

## 文件清单

| 文件 | 内容 | 什么时候查 |
| --- | --- | --- |
| [architecture-facts.md](./architecture-facts.md) | **架构事实底稿**：全局约定、十个业务域总表、38 张表的字段与枚举字面量、对外端点清单、68 个权限点码、数据面内部接口 | 写新篇目时先查这份——要落表名、字段、端点、权限点码，都在这里 |
| [doc-code-divergences.md](./doc-code-divergences.md) | **「文档与代码不一致」清单**：逐条写明「文档怎么说 / 代码实际怎么做 / 正文按哪个写」，外加「明确不要写进正文的六条」 | 动笔前必查；上游文档与代码打架时以这份为准 |
| [catalog-routing-traffic.md](./catalog-routing-traffic.md) | 模型资源 `/catalog`、路由策略 `/routing`、流量管控 `/traffic` 三域的机制细节与「不显然的事实」 | 写模块 02、03、04 时查 |
| [observability-and-alerts.md](./observability-and-alerts.md) | 观测与成本 `/observability`、概览 `/overview`、用量入库算法、告警求值算法 | 写模块 05、06 与业务 08 时查 |
| [security-and-audit.md](./security-and-audit.md) | 安全合规 `/security`、变更与审计 `/audit`、变更管控关卡、审计留痕中间件 | 写模块 07、08 与业务 09、10 时查 |
| [org-system-support.md](./org-system-support.md) | 组织与账户 `/org`、平台设置 `/system`、运营支持 `/support`、通知投递 | 写模块 09、10、11 与业务 11 时查 |

## 怎么用

1. **先定口径**：新写或修订一篇，先打开 [doc-code-divergences.md](./doc-code-divergences.md)，
   把这一篇会碰到的字段过一遍。凡文档与代码冲突的条目，正文按清单里的「正文按哪个写」那列写。
2. **再取事实**：要落表名、字段、枚举、端点、权限点码，查
   [architecture-facts.md](./architecture-facts.md)；要写某个域的算法与规则，查对应的域底稿。
3. **核对上游**：底稿是从上游仓库的源码逐个文件读出来的。上游改了代码，底稿就过时了——
   改了上游就回源码核一遍，再更新底稿，别只改正文。
4. **写完自查**：正文里出现而底稿里查不到的事实，多半是编的，删掉或去源码里找到它。

## 一条硬规矩

**事实以代码为准。** 上游的 `README.md` 与 `docs/架构方案.md` 属于介绍材料，与代码冲突时按代码写；
冲突点已经全部收进 [doc-code-divergences.md](./doc-code-divergences.md)，不要重新踩一遍。

上游代码在本机的位置：`/Users/lian/QiZhiDaHubPlatform`（不在本博客仓库内，是独立仓库）。
