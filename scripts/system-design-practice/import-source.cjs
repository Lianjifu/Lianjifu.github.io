'use strict';
/* 从《系统设计知识点总纲》抽出第 01–23 章，落成「系统设计实战手记」的冻结源稿。
 *
 * 用法：
 *   node scripts/system-design-practice/import-source.cjs /path/to/系统设计知识点总纲.md
 *
 * 输入是那份 3MB 的单文件总纲；输出是 docs/system-design-practice-source/NN-<slug>.md，
 * 每篇带 front matter（title / desc），正文原样保留。
 *
 * 抽完只跑一次：源稿冻结后，正文改动直接改 docs/ 下的文件，不再回读总纲。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'docs/system-design-practice-source');

/* 篇号 → { slug, title, desc }。title 用博客口径的短标题，desc 是列表页与搜索索引用的一句话。 */
const TABLE = [
  {
    no: 1,
    slug: 'methodology-playbook',
    title: '走进系统设计：方法论与作战手册',
    desc: '六阶段作战循环 S0 定题到 S5 闭环：定题、建模、决策、论证、兜底、闭环，每个阶段都有可验收的产出与护栏清单。',
  },
  {
    no: 2,
    slug: 'news-feed',
    title: 'News Feed 信息流系统设计',
    desc: '读多写少、热点极端的信息流系统：推拉取舍、写放大、读己所写、可见性读时过滤与扇出对账。',
  },
  {
    no: 3,
    slug: 'flash-sale-booking',
    title: '秒杀系统与订票系统设计',
    desc: '有限资源、瞬时高并发、不能超卖：秒杀的一维库存与订票的二维座位，两套库存模型、状态机与降级路径的对照设计。',
  },
  {
    no: 4,
    slug: 'user-system',
    title: '用户系统设计：数据库与缓存',
    desc: '强身份正确性、极低延迟、高安全与读多写少四者叠加：表设计、鉴权读放大、哈希成本与唯一性保证。',
  },
  {
    no: 5,
    slug: 'site-api-short-url',
    title: '网站系统、API 设计与短网址',
    desc: '一次请求如何走完 DNS、TCP、TLS、CDN、网关、服务、缓存与数据库，以及如何把它封装成外部开发者敢依赖的契约。',
  },
  {
    no: 6,
    slug: 'coupon-system',
    title: '优惠券系统设计',
    desc: '券模型与状态机、叠加组合、领取与核销的原子性、金额分摊与退款：优惠券系统的难点在规则与预算的精确执行。',
  },
  {
    no: 7,
    slug: 'comment-system',
    title: '评论系统设计',
    desc: '百万级列表读、层叠回复不递归查询、点赞洪峰不丢计数、新评论插入分页稳定：评论系统的四个真问题。',
  },
  {
    no: 8,
    slug: 'ad-event-pipeline',
    title: '数据密集型系统：广告事件聚合与监控',
    desc: '每天数十亿条曝光、点击与转化事件，如何在高吞吐下做到不丢、不重、不乱序、口径一致。',
  },
  {
    no: 9,
    slug: 'recommendation-system',
    title: '推荐系统设计：信息流与商品推荐',
    desc: '排序会改变下一轮训练数据的分布：反馈回路、样本与特征穿越、位置偏差与多目标、冷启动与探索、AB 实验。',
  },
  {
    no: 10,
    slug: 'mysql-index-transaction',
    title: 'MySQL 索引与事务',
    desc: '一条查询为什么走这个索引、一次并发为什么死锁、一个事务为什么看不到最新数据：MySQL 的三件事。',
  },
  {
    no: 11,
    slug: 'database-sharding',
    title: '数据库扩展与一致性哈希',
    desc: '怎么拆、怎么路由、怎么扩、扩容期间怎么仍然可用：单库单表撞到瓶颈后的四个问题与一致性哈希的解法。',
  },
  {
    no: 12,
    slug: 'gfs',
    title: '分布式文件系统（GFS）',
    desc: '单 Master 管元数据、64MB 块、三副本与租约：GFS 的弱一致与追加优先，如何倒逼应用层自己保证幂等。',
  },
  {
    no: 13,
    slug: 'bigtable',
    title: '分布式数据库 Bigtable',
    desc: '稀疏、有序、多版本的巨型 Map：读写路径、Bloom、Row Key 设计，以及 LSM-Tree 的读、写与空间三重放大。',
  },
  {
    no: 14,
    slug: 'mapreduce',
    title: '分布式计算 MapReduce',
    desc: '让上千个任务在廉价机器上跑完且结果正确：Shuffle、溢写、推测执行，以及数据倾斜与磁盘 IO 的治理。',
  },
  {
    no: 15,
    slug: 'twitter-search',
    title: '推特搜索系统设计',
    desc: '每秒数十万条新内容秒级可搜、一次查询扫完上千个分片：倒排索引与近实时构建、scatter-gather、BM25 与 LTR。',
  },
  {
    no: 16,
    slug: 'collaborative-editing',
    title: '文档协同编辑系统设计',
    desc: '多副本并发操作后收敛到同一份文档，且合并结果仍符合各自意图：OT 与 CRDT 两条路线的取舍。',
  },
  {
    no: 17,
    slug: 'chat-system',
    title: '聊天系统设计',
    desc: '300 万在线连接的内存开销：会话内不丢、不重、有序，长连接与消息链路、群聊扩散与多端同步。',
  },
  {
    no: 18,
    slug: 'realtime-game',
    title: '实时对战系统设计：国际象棋',
    desc: '低延迟、强一致、服务端权威、断线可恢复、计时公平与防作弊：用事件与版本号保证双方看到同一局棋。',
  },
  {
    no: 19,
    slug: 'video-streaming',
    title: '视频流系统设计',
    desc: '分片上传、转码切片、ABR 与首帧、CDN 调度：在 3Tbps 量级的带宽账单下把首帧压到 1 秒内。',
  },
  {
    no: 20,
    slug: 'lbs',
    title: '基于地理位置的信息系统（LBS）',
    desc: '百万级高频位置更新之上毫秒级回答「附近有什么」：空间索引、附近检索、位置上报与派单的唯一性保证。',
  },
  {
    no: 21,
    slug: 'model-inference',
    title: '机器学习基础设施：模型推理服务',
    desc: 'Prefill 决定首字快不快、Decode 决定读得顺不顺、KV Cache 决定能同时服务多少人：延迟、吞吐与成本的三角约束。',
  },
  {
    no: 22,
    slug: 'ai-gateway',
    title: 'AI 网关系统设计',
    desc: '业务访问多家模型厂商的唯一出口：协议归一、错误码统一、重试与降级链、缓存隔离与 token 计费。',
  },
  {
    no: 23,
    slug: 'prompt-playground',
    title: 'AI 产品：Prompt Playground',
    desc: '把 Prompt、模型参数与模型路由变成可版本化、可灰度、可评测、可计费的工程资产。',
  },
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

/* 按「## 第X章」切块 */
function splitChapters(text) {
  const out = new Map();
  const parts = text.split(/\n(?=##\s)/);
  for (const p of parts) {
    const head = p.split('\n', 1)[0];
    const m = head.match(/^##\s*第([一二三四五六七八九十]+)章\s*(.*)$/);
    if (!m) continue;
    const no = cnToInt(m[1]);
    if (!no) continue;
    const rest = p.slice(head.length).replace(/^\n+/, '');
    out.set(no, { title: m[2].trim(), body: rest });
  }
  return out;
}

const src = process.argv[2];
if (!src) {
  console.error('用法：node scripts/system-design-practice/import-source.cjs <系统设计知识点总纲.md>');
  process.exit(1);
}
if (!fs.existsSync(src)) {
  console.error('找不到源文件：' + src);
  process.exit(1);
}

const chapters = splitChapters(fs.readFileSync(src, 'utf8'));
fs.mkdirSync(OUT_DIR, { recursive: true });

let written = 0;
for (const row of TABLE) {
  const ch = chapters.get(row.no);
  if (!ch) throw new Error('总纲里没有第 ' + row.no + ' 章');
  const body = ch.body.replace(/\s+$/, '') + '\n';
  const front = ['---', 'title: ' + row.title, 'desc: ' + row.desc, '---', ''].join('\n');
  const file = path.join(OUT_DIR, String(row.no).padStart(2, '0') + '-' + row.slug + '.md');
  fs.writeFileSync(file, front + body);
  written++;
  console.log(
    '写入 docs/system-design-practice-source/' + path.basename(file) + '  ' + body.length + ' 字符'
  );
}
console.log('\n共 ' + written + ' 篇源稿');
