'use strict';
/* 插图几何体检（公用）：手写或生成的 SVG 最容易出的四类问题。
 *
 *   1. 文本超出画布（viewBox）
 *   2. 文本超出它所在的方框（按文本中心点落在哪个 rect 里判断）
 *   3. 同一行上的两段文本互相重叠
 *   4. 方框或线段跑出画布
 *
 * 只做几何估算：汉字按字号等宽，英文字母与数字按 0.56 倍字号，够抓出
 * 「字比框长」这类问题，不追求像素级精确。
 */

const fs = require('fs');
const path = require('path');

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
  if (/[iljt.,:;'|!()\[\]·•]/.test(ch)) return size * 0.3;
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
    .replace(/<defs[\s\S]*?<\/defs>/g, '');

  const rects = [...body.matchAll(/<rect\b[^>]*\/?>/g)]
    .map((m) => {
      const t = m[0];
      return {
        x: num(t, 'x', 0),
        y: num(t, 'y', 0),
        w: num(t, 'width', 0),
        h: num(t, 'height', 0),
        fill: attr(t, 'fill') || '',
        full: num(t, 'width', 0) >= vw - 1 && num(t, 'height', 0) >= vh - 1,
      };
    })
    /* archify 的语义图标把徽标画在带 transform 的分组里，用的是局部坐标
       （x、y 为负），那是图标底板不是画布上的方框，放行 */
    .filter((r) => r.x >= 0 && r.y >= 0);
  const lines = [...body.matchAll(/<line\b[^>]*\/?>/g)].map((m) => ({
    x1: num(m[0], 'x1', 0),
    y1: num(m[0], 'y1', 0),
    x2: num(m[0], 'x2', 0),
    y2: num(m[0], 'y2', 0),
  }));
  const texts = [];
  [...body.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)].forEach((m) => {
    const t = '<text ' + m[1] + '>';
    const baseSize = num(t, 'font-size', 12);
    const baseAnchor = attr(t, 'text-anchor') || 'start';
    const inner = m[2];
    const spans = [...inner.matchAll(/<tspan\b([^>]*)>([\s\S]*?)<\/tspan>/g)];
    /* 一行一条：archify 把副标题排成多个 tspan，每行一个 dy，
       合并算成一段会把宽度与基线都算错。 */
    const push = (s, attrs, size, anchor, x, y) => {
      if (!s) return;
      const w = textWidth(s, size);
      texts.push({
        s,
        x,
        y,
        size,
        w,
        x0: anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x,
        x1: anchor === 'middle' ? x + w / 2 : anchor === 'end' ? x : x + w,
      });
    };
    if (!spans.length) {
      push(unescape(inner.replace(/<[^>]+>/g, '')).trim(), m[1], baseSize, baseAnchor, num(t, 'x', 0), num(t, 'y', 0));
      return;
    }
    let dy = 0;
    spans.forEach((sp) => {
      const attrs = sp[1];
      const size = num(attrs, 'font-size', baseSize);
      const anchor = attr(attrs, 'text-anchor') || baseAnchor;
      const x = num(attrs, 'x', num(t, 'x', 0));
      if (/dy=/.test(attrs)) dy += num(attrs, 'dy', 0);
      const y = num(attrs, 'y', num(t, 'y', 0) + dy);
      push(unescape(sp[2].replace(/<[^>]+>/g, '')).trim(), attrs, size, anchor, x, y);
    });
  });

  rects.forEach((r) => {
    if (r.full) return;
    if (r.x < vx - 0.5 || r.y < vy - 0.5 || r.x + r.w > vx + vw + 0.5 || r.y + r.h > vy + vh + 0.5) {
      problems.push('方框跑出画布：rect x=' + r.x + ' y=' + r.y + ' w=' + r.w + ' h=' + r.h);
    }
  });
  lines.forEach((l) => {
    const xs = [l.x1, l.x2];
    const ys = [l.y1, l.y2];
    const allOutX = xs.every((x) => x < vx || x > vx + vw);
    const allOutY = ys.every((y) => y < vy || y > vy + vh);
    if (allOutX || allOutY) problems.push('线段整条在画布外：line ' + [l.x1, l.y1, l.x2, l.y2].join(','));
  });

  texts.forEach((t) => {
    if (t.x0 < vx + 2 || t.x1 > vx + vw - 2 || t.y < vy + t.size || t.y > vy + vh - 2) {
      problems.push('文本超出画布：「' + t.s + '」x ' + t.x0.toFixed(0) + '–' + t.x1.toFixed(0) + ' y ' + t.y);
      return;
    }
    const cx = (t.x0 + t.x1) / 2;
    /* 文本基线要落在方框的竖直范围内：早先的条件允许匹配到文字下方的那一行，
       会把上一行的文字判到下一行的框里。 */
    const inside = rects
      .filter(
        (r) =>
          !r.full &&
          cx > r.x + 2 &&
          cx < r.x + r.w - 2 &&
          t.y >= r.y - 1 &&
          t.y <= r.y + r.h + 1
      )
      .sort((a, b) => a.w * a.h - b.w * b.h)[0];
    if (!inside) return;
    const pad = 4;
    /* 有些图把文字按坐标居中，却不写 text-anchor。写死的对齐方式判成越界时，
       再按居中、左对齐、右对齐各试一遍：只要有一种排法落在框里就算过关。 */
    const fits = (a, b) => a >= inside.x + pad && b <= inside.x + inside.w - pad;
    if (!fits(t.x0, t.x1)) {
      const w = t.w;
      const ok = [
        [t.x - w / 2, t.x + w / 2], // 居中
        [t.x - w, t.x], // 右对齐
      ].some((p) => fits(p[0], p[1]));
      if (!ok) {
        problems.push(
          '文本超出方框：「' + t.s + '」宽 ' + (t.x1 - t.x0).toFixed(0) +
            '，框宽 ' + inside.w + '（x ' + inside.x + '–' + (inside.x + inside.w) + '）'
        );
      }
    }
    /* 纵向留半个像素的余量：生成器算出来的坐标常有零点几像素的抖动，
       卡得死会把没问题的图判成越界。小方框的余量按比例收，别把徽标判成越界。 */
    const EPS = 0.5;
    const inset = Math.min(2, inside.h * 0.12);
    if (
      t.y - t.size * 0.85 < inside.y + inset - EPS ||
      t.y + t.size * 0.2 > inside.y + inside.h - inset + EPS
    ) {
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

/* 查一个目录下的全部 svg，返回 { bad, total, problems } */
function checkDir(dir) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.svg'))
    .map((f) => path.join(dir, f));
  let bad = 0;
  const problems = [];
  files.forEach((f) => {
    const ps = check(f);
    if (ps.length) {
      bad++;
      ps.forEach((p) => problems.push(p));
    }
  });
  return { bad, total: files.length, problems };
}

module.exports = { check, checkDir, textWidth, charWidth };
