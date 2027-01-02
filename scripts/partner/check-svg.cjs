'use strict';
/* 「企智搭 · 数字伙伴产品设计手记」插图体检：手写 SVG 最容易出的几类问题。
 *
 * 用法：
 *   node scripts/partner/check-svg.cjs                      全部插图
 *   node scripts/partner/check-svg.cjs a.svg b.svg          指定插图
 *
 * 查六件事：
 *   1. 文本超出画布（viewBox）
 *   2. 文本超出它所在的方框（按文本中心点落在哪个 rect 里判断）
 *   3. 同一行上的两段文本互相重叠
 *   4. 方框或线段跑出画布
 *   5. XML 合法性：正文里写了 <Foo> 或 < 这样的裸尖括号而没转义时，
 *      浏览器会整个拒绝渲染这张图，几何检查看不出这个问题
 *   6. 文字被后画的不透明方框盖住：说明框的 <rect> 写在 <text> 之后时，
 *      图上只剩一块空色块，几何检查看不出来
 *
 * 只做几何估算：汉字按字号等宽，英文字母与数字按 0.56 倍字号，够抓出
 * 「字比框长」这类问题，不追求像素级精确。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DIR = path.join(ROOT, 'images/partner');

const attr = (tag, name) => {
  const m = tag.match(new RegExp('(?:^|\\s)' + name + '="([^"]*)"'));
  return m ? m[1] : null;
};
const num = (tag, name, dflt) => {
  const v = attr(tag, name);
  return v === null || v === '' ? dflt : Number(v);
};

const charWidth = (ch, size) => {
  const c = ch.codePointAt(0);
  if (c >= 0x2e80) return size; // 汉字与全角标点
  if (ch === ' ') return size * 0.3;
  if (/[A-Z]/.test(ch)) return size * 0.66;
  if (/[iljt.,:;'|!()\[\]]/.test(ch)) return size * 0.3;
  if (/[mwMW]/.test(ch)) return size * 0.86;
  return size * 0.56;
};
const textWidth = (s, size) => [...s].reduce((w, ch) => w + charWidth(ch, size), 0);

const unescape = (s) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

function check(file) {
  const problems = [];
  const svg = fs.readFileSync(file, 'utf8');
  const vb = svg.match(/viewBox="([^"]+)"/);
  if (!vb) return ['没有 viewBox'];
  const [vx, vy, vw, vh] = vb[1].trim().split(/[\s,]+/).map(Number);
  const tag = path.basename(file);

  /* 去掉 <style>、<defs> 里的内容与注释，避免把 marker 当成图形 */
  const body = svg
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<defs[\s\S]*?<\/defs>/g, '')
    /* 带 transform 的分组用局部坐标画（archify 的图标徽标画在 -4,-4），
     * 几何估算按画布坐标算，会误报「跑出画布」，这里整组去掉 */
    .replace(/<g\b[^>]*\btransform="[^"]*"[^>]*>[\s\S]*?<\/g>/g, '');

  const rects = [...body.matchAll(/<rect\b[^>]*\/?>/g)].map((m) => {
    const t = m[0];
    return {
      x: num(t, 'x', 0),
      y: num(t, 'y', 0),
      w: num(t, 'width', 0),
      h: num(t, 'height', 0),
      fill: attr(t, 'fill') || '',
      full: num(t, 'width', 0) >= vw - 1 && num(t, 'height', 0) >= vh - 1,
      at: m.index,
    };
  });
  const lines = [...body.matchAll(/<line\b[^>]*\/?>/g)].map((m) => ({
    x1: num(m[0], 'x1', 0),
    y1: num(m[0], 'y1', 0),
    x2: num(m[0], 'x2', 0),
    y2: num(m[0], 'y2', 0),
  }));
  const texts = [...body.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)].map((m) => {
    const t = '<text ' + m[1] + '>';
    const inner = m[2].replace(/<[^>]+>/g, '');
    const size = num(t, 'font-size', 12);
    const anchor = attr(t, 'text-anchor') || 'start';
    const w = textWidth(unescape(inner), size);
    const x = num(t, 'x', 0);
    return {
      s: unescape(inner).trim(),
      x,
      y: num(t, 'y', 0),
      size,
      x0: anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x,
      x1: anchor === 'middle' ? x + w / 2 : anchor === 'end' ? x : x + w,
      at: m.index,
    };
  });

  rects.forEach((r) => {
    if (r.full) return;
    if (r.x < vx - 0.5 || r.y < vy - 0.5 || r.x + r.w > vx + vw + 0.5 || r.y + r.h > vy + vh + 0.5) {
      problems.push('方框跑出画布：rect x=' + r.x + ' y=' + r.y + ' w=' + r.w + ' h=' + r.h);
    }
  });
  lines.forEach((l) => {
    /* 时序图的生命线可以画到画布外被裁掉，不算问题；整条线都在画布外才是错的 */
    const xs = [l.x1, l.x2];
    const ys = [l.y1, l.y2];
    const allOutX = xs.every((x) => x < vx || x > vx + vw);
    const allOutY = ys.every((y) => y < vy || y > vy + vh);
    if (allOutX || allOutY) problems.push('线段整条在画布外：line ' + [l.x1, l.y1, l.x2, l.y2].join(','));
  });

  texts.forEach((t) => {
    const cx = (t.x0 + t.x1) / 2;
    /* 后画的不透明方框会把先画的文字盖住：图看着有底色块，文字却不见了 */
    const cover = rects.find(
      (r) =>
        !r.full &&
        r.at > t.at &&
        r.fill !== 'none' &&
        !/transparent/i.test(r.fill) &&
        cx > r.x &&
        cx < r.x + r.w &&
        t.y > r.y &&
        t.y < r.y + r.h
    );
    if (cover) {
      problems.push(
        '文字被后画的方框盖住：「' + t.s + '」y ' + t.y +
          '，rect x=' + cover.x + ' y=' + cover.y + ' w=' + cover.w + ' h=' + cover.h
      );
    }
    if (t.x0 < vx + 2 || t.x1 > vx + vw - 2 || t.y < vy + t.size || t.y > vy + vh - 2) {
      problems.push('文本超出画布：「' + t.s + '」x ' + t.x0.toFixed(0) + '–' + t.x1.toFixed(0) + ' y ' + t.y);
      return;
    }
    /* 文本所在的方框：中心点严格落在 rect 里、且字身整段在框的纵向范围内，
     * 取最内层（面积最小）的那个；框下方的图注不算框内文字 */
    const inside = rects
      .filter(
        (r) =>
          !r.full &&
          cx > r.x + 2 &&
          cx < r.x + r.w - 2 &&
          t.y - t.size * 0.7 >= r.y &&
          t.y + 1 <= r.y + r.h
      )
      .sort((a, b) => a.w * a.h - b.w * b.h)[0];
    if (!inside) return;
    const pad = 4;
    if (t.x0 < inside.x + pad || t.x1 > inside.x + inside.w - pad) {
      problems.push(
        '文本超出方框：「' + t.s + '」宽 ' + (t.x1 - t.x0).toFixed(0) +
          '，框宽 ' + inside.w + '（x ' + inside.x + '–' + (inside.x + inside.w) + '）'
      );
    }
    if (t.y - t.size * 0.85 < inside.y + 2 || t.y + t.size * 0.2 > inside.y + inside.h - 2) {
      problems.push('文本超出方框（纵向）：「' + t.s + '」y ' + t.y + '，框 y ' + inside.y + '–' + (inside.y + inside.h));
    }
  });

  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i];
      const b = texts[j];
      if (Math.abs(a.y - b.y) >= Math.min(a.size, b.size) * 0.8) continue;
      if (a.x0 < b.x1 - 2 && b.x0 < a.x1 - 2) {
        problems.push('同一行文本重叠：「' + a.s + '」与「' + b.s + '」（y ' + a.y + '）');
      }
    }
  }

  return problems.map((p) => tag + '：' + p);
}

const args = process.argv.slice(2);
const files = args.length
  ? args.map((a) => path.resolve(a))
  : fs.readdirSync(DIR)
      .filter((f) => f.endsWith('.svg') && f.startsWith('partner-'))
      .map((f) => path.join(DIR, f));

/* XML 合法性：标签配对 + 同一标签里重复的属性 + 文本里的裸尖括号与裸 &。
 * 浏览器遇到不合法 XML 会整张拒绝渲染，页面上留一片空白。 */
const checkXml = (file) => {
  const source = fs.readFileSync(file, 'utf8');
  const stack = [];
  const re = /<\/?([A-Za-z][\w:-]*)([^>]*?)(\/?)>/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    if (m[0].startsWith('<?') || m[0].startsWith('<!')) continue;
    if (m[0].startsWith('</')) {
      const open = stack.pop();
      if (open !== m[1]) {
        return 'XML 不合法：标签 </' + m[1] + '> 与 <' + open + '> 不配对';
      }
      continue;
    }
    /* 同一个属性写了两遍（多半是 text-anchor 之类被手写时重复）：XML 解析器直接报
     * 「Attribute redefined」，整张图不显示，而几何检查看不出任何问题。 */
    const names = [...m[2].matchAll(/([\w:-]+)\s*=\s*(?:"[^"]*"|'[^']*')/g)].map((a) => a[1]);
    const dup = [...new Set(names.filter((n) => names.filter((x) => x === n).length > 1))];
    if (dup.length) {
      return 'XML 不合法：<' + m[1] + '> 的属性 ' + dup.join('、') + ' 重复';
    }
    if (!m[3]) stack.push(m[1]);
  }
  if (stack.length) return 'XML 不合法：未闭合的标签 <' + stack[stack.length - 1] + '>';
  const text = source.replace(/<[^<>]*>/g, '');
  const bare = text.match(/<[^<]*>/);
  if (bare) return 'XML 不合法：文本里有未转义的尖括号「' + bare[0].slice(0, 20) + '」';
  const amp = text.match(/&(?!#\d+;|#x[0-9a-fA-F]+;|[a-zA-Z][a-zA-Z0-9]*;)/);
  if (amp) return 'XML 不合法：文本里有未转义的 & 「' + amp[0] + '」';
  return null;
};

let bad = 0;
files.forEach((f) => {
  if (!fs.existsSync(f)) {
    console.error('× 缺文件：' + f);
    bad++;
    return;
  }
  const problems = check(f);
  const xml = checkXml(f);
  if (xml) problems.push(xml);
  if (problems.length) {
    bad++;
    problems.forEach((p) => console.error('× ' + p));
  }
});

if (bad) {
  console.error('\n' + bad + ' 张插图有几何问题（共查 ' + files.length + ' 张）');
  process.exit(1);
}
console.log('插图体检：' + files.length + ' 张，文本都在画布与方框之内，XML 全部合法，全部通过');
