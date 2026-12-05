'use strict';
/* 从《系统设计知识点总纲》抽出源稿，落成「系统设计实战手记」的冻结源稿。
 *
 * 用法：
 *   node scripts/system-design-practice/import-source.cjs /path/to/系统设计知识点总纲.md
 *
 * 输入是那份 3MB 的单文件总纲；输出是 docs/system-design-practice-source/NN-<slug>.md，
 * 每篇带 front matter（title / desc），正文原样保留。
 *
 * 抽出的是总纲的第 01–23 章，加上末尾两篇方法论附录（工具箱、CAP 与 BASE）。
 * 附录里有几处按「书」写的措辞（「本书 42 章」「本书的降级矩阵」），发布前要改成
 * 「原书」「本系列」——改动只在这一份替换表里，替换不到就报错，避免静默漏改。
 *
 * 抽完只跑一次：源稿冻结后，正文改动直接改 docs/ 下的文件，不再回读总纲。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'docs/system-design-practice-source');

/* [篇号, 源稿, 标题, slug, desc] —— 源稿是总纲章号，或 'toolbox' / 'cap' 两篇附录 */
const TABLE = [
  [1, 1, '走进系统设计：方法论与作战手册', 'methodology-playbook', '六阶段作战循环 S0 定题到 S5 闭环：定题、建模、决策、论证、兜底、闭环，每个阶段都有可验收的产出与护栏清单。'],
  [2, 'toolbox', '方法论工具箱', 'methodology-toolbox', '十八件自有方法、外部通用框架与按场景路由：拿到一道题时，此刻该拿哪一件工具、做完拿什么核对。'],
  [3, 'cap', 'CAP 定理与 BASE 理论', 'cap-and-base', 'CAP 到底说了什么、五个常见误解、BASE 的落地形态、一致性谱系、PACELC，以及不同存储的 CAP 落地对照与决策口径。'],
  [4, 2, 'News Feed 信息流系统设计', 'news-feed', '读多写少、热点极端的信息流系统：推拉取舍、写放大、读己所写、可见性读时过滤与扇出对账。'],
  [5, 3, '秒杀系统与订票系统设计', 'flash-sale-booking', '有限资源、瞬时高并发、不能超卖：秒杀的一维库存与订票的二维座位，两套库存模型、状态机与降级路径的对照设计。'],
  [6, 4, '用户系统设计：数据库与缓存', 'user-system', '强身份正确性、极低延迟、高安全与读多写少四者叠加：表设计、鉴权读放大、哈希成本与唯一性保证。'],
  [7, 5, '网站系统、API 设计与短网址', 'site-api-short-url', '一次请求如何走完 DNS、TCP、TLS、CDN、网关、服务、缓存与数据库，以及如何把它封装成外部开发者敢依赖的契约。'],
  [8, 6, '优惠券系统设计', 'coupon-system', '券模型与状态机、叠加组合、领取与核销的原子性、金额分摊与退款：优惠券系统的难点在规则与预算的精确执行。'],
  [9, 7, '评论系统设计', 'comment-system', '百万级列表读、层叠回复不递归查询、点赞洪峰不丢计数、新评论插入分页稳定：评论系统的四个真问题。'],
  [10, 8, '数据密集型系统：广告事件聚合与监控', 'ad-event-pipeline', '每天数十亿条曝光、点击与转化事件，如何在高吞吐下做到不丢、不重、不乱序、口径一致。'],
  [11, 9, '推荐系统设计：信息流与商品推荐', 'recommendation-system', '排序会改变下一轮训练数据的分布：反馈回路、样本与特征穿越、位置偏差与多目标、冷启动与探索、AB 实验。'],
  [12, 10, 'MySQL 索引与事务', 'mysql-index-transaction', '一条查询为什么走这个索引、一次并发为什么死锁、一个事务为什么看不到最新数据：MySQL 的三件事。'],
  [13, 11, '数据库扩展与一致性哈希', 'database-sharding', '怎么拆、怎么路由、怎么扩、扩容期间怎么仍然可用：单库单表撞到瓶颈后的四个问题与一致性哈希的解法。'],
  [14, 12, '分布式文件系统（GFS）', 'gfs', '单 Master 管元数据、64MB 块、三副本与租约：GFS 的弱一致与追加优先，如何倒逼应用层自己保证幂等。'],
  [15, 13, '分布式数据库 Bigtable', 'bigtable', '稀疏、有序、多版本的巨型 Map：读写路径、Bloom、Row Key 设计，以及 LSM-Tree 的读、写与空间三重放大。'],
  [16, 14, '分布式计算 MapReduce', 'mapreduce', '让上千个任务在廉价机器上跑完且结果正确：Shuffle、溢写、推测执行，以及数据倾斜与磁盘 IO 的治理。'],
  [17, 15, '推特搜索系统设计', 'twitter-search', '每秒数十万条新内容秒级可搜、一次查询扫完上千个分片：倒排索引与近实时构建、scatter-gather、BM25 与 LTR。'],
  [18, 16, '文档协同编辑系统设计', 'collaborative-editing', '多副本并发操作后收敛到同一份文档，且合并结果仍符合各自意图：OT 与 CRDT 两条路线的取舍。'],
  [19, 17, '聊天系统设计', 'chat-system', '300 万在线连接的内存开销：会话内不丢、不重、有序，长连接与消息链路、群聊扩散与多端同步。'],
  [20, 18, '实时对战系统设计：国际象棋', 'realtime-game', '低延迟、强一致、服务端权威、断线可恢复、计时公平与防作弊：用事件与版本号保证双方看到同一局棋。'],
  [21, 19, '视频流系统设计', 'video-streaming', '分片上传、转码切片、ABR 与首帧、CDN 调度：在 3Tbps 量级的带宽账单下把首帧压到 1 秒内。'],
  [22, 20, '基于地理位置的信息系统（LBS）', 'lbs', '百万级高频位置更新之上毫秒级回答「附近有什么」：空间索引、附近检索、位置上报与派单的唯一性保证。'],
  [23, 21, '机器学习基础设施：模型推理服务', 'model-inference', 'Prefill 决定首字快不快、Decode 决定读得顺不顺、KV Cache 决定能同时服务多少人：延迟、吞吐与成本的三角约束。'],
  [24, 22, 'AI 网关系统设计', 'ai-gateway', '业务访问多家模型厂商的唯一出口：协议归一、错误码统一、重试与降级链、缓存隔离与 token 计费。'],
  [25, 23, 'AI 产品：Prompt Playground', 'prompt-playground', '把 Prompt、模型参数与模型路由变成可版本化、可灰度、可评测、可计费的工程资产。'],
];

const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function cnToInt(s) {
  if (CN_NUM[s]) return CN_NUM[s];
  if (s.startsWith('十')) return 10 + (CN_NUM[s[1]] || 0);
  if (s.includes('十')) {
    const [a, b] = s.split('十');
    return CN_NUM[a] * 10 + (b ? CN_NUM[b] : 0);
  }
  return null;
}

/* 按「## 标题」切块 */
function splitBlocks(text) {
  const out = [];
  const parts = text.split(/\n(?=##\s)/);
  for (const p of parts) {
    const head = p.split('\n', 1)[0];
    out.push({ head: head.replace(/^##\s*/, '').trim(), body: p.slice(head.length).replace(/^\n+/, '') });
  }
  return out;
}

/* 附录里按「书」写的措辞，改成博客口径 */
const REPLACEMENTS_TOOLBOX = [
  ['本书自有的十八件方法', '本系列自有的十八件方法'],
  ['这十八件在本书 42 章里反复使用', '这十八件在原书 42 章里反复使用'],
  ['在 42 章里反复出现', '在原书 42 章里反复出现'],
  ['落回本书的表格格式', '落回本系列那套表格格式'],
  ['本书的「四类正确性」「降级矩阵」', '本系列的「四类正确性」「降级矩阵」'],
  ['本书六段结构', '本系列六段结构'],
  ['没人填本书的表', '没人填本系列那套表'],
  ['落回本书的十八件', '落回本系列这十八件'],
  ['和 42 章不是一个体例', '和原书 42 章不是一个体例'],
  ['这一轮补齐 32 章内容后新增的', '原书后期补齐内容时新增的'],
];

const REPLACEMENTS_CAP = [
  ['BASE 与本书的口径', 'BASE 与本系列的口径'],
  ['| 档位 | 定义 | 额外代价 | 典型场景 | 本书对应 |', '| 档位 | 定义 | 额外代价 | 典型场景 | 本系列对应 |'],
  ['| 系统 / 本书章节 |', '| 系统 / 出自哪一篇 |'],
  ['例子（本书章节）', '例子（出自哪一篇）'],
  ['（本书口径）', '（本系列口径）'],
  ['本书的**降级矩阵**', '本系列的**降级矩阵**'],
  ['落回本书的线索', '落回本系列的线索'],
];

/* 附录篇首的说明：讲清「章」与「篇」的对应 */
const NOTE =
  '> **说明**：本文出自《系统设计知识点总纲》的附录。文中的「第 NN 章」「§NN.x」指原书的章与小节，' +
  '在本站对应「第 NN 篇」；「§x.N」指各篇自己的第 N 小节。\n';

const src = process.argv[2];
if (!src) {
  console.error('用法：node scripts/system-design-practice/import-source.cjs <系统设计知识点总纲.md>');
  process.exit(1);
}
if (!fs.existsSync(src)) {
  console.error('找不到源文件：' + src);
  process.exit(1);
}

const blocks = splitBlocks(fs.readFileSync(src, 'utf8'));
const byName = {};
blocks.forEach((b) => {
  byName[b.head] = b;
});

const appendixOf = {
  toolbox: '方法论工具箱',
  cap: 'CAP 定理与 BASE 理论',
};

fs.mkdirSync(OUT_DIR, { recursive: true });

let written = 0;
for (const [flat, from, title, slug, desc] of TABLE) {
  let body;
  let isAppendix = false;

  if (typeof from === 'number') {
    const head = blocks.find((b) => {
      const m = b.head.match(/^第([一二三四五六七八九十]+)章/);
      return m && cnToInt(m[1]) === from;
    });
    if (!head) throw new Error('总纲里没有第 ' + from + ' 章');
    body = head.body;
  } else {
    isAppendix = true;
    const name = appendixOf[from];
    const block = byName[name];
    if (!block) throw new Error('总纲里没有「' + name + '」这一节');
    body = block.body;
    const list = from === 'toolbox' ? REPLACEMENTS_TOOLBOX : REPLACEMENTS_CAP;
    list.forEach(([from_, to]) => {
      if (!body.includes(from_)) throw new Error('附录措辞替换没命中：' + from_);
      body = body.split(from_).join(to);
    });
    body = NOTE + body;
  }

  body = body.replace(/\s+$/, '') + '\n';
  const front = ['---', 'title: ' + title, 'desc: ' + desc, '---', ''].join('\n');
  const file = path.join(
    OUT_DIR,
    String(flat).padStart(2, '0') + '-' + slug + '.md'
  );
  fs.writeFileSync(file, front + body);
  written++;
  console.log(
    '写入 docs/system-design-practice-source/' +
      path.basename(file) +
      '  ' +
      body.length +
      ' 字符' +
      (isAppendix ? '（附录）' : '')
  );
}
console.log('\n共 ' + written + ' 篇源稿');
