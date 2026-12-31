/* 「软件系统设计手记」正文里的容量估算器。
 *
 * 源稿 12.5 节放了一个 <div class="sd-calc">：四个输入（峰值、单节点吞吐、
 * 目标利用率、允许故障节点数），几个输出（承载峰值要的节点数、建议部署的节点数、
 * 故障后剩余节点的理论吞吐与它们要扛的实际负载）。没有 JS 时输出停在源稿写死的默认值，
 * 页面照常可读；有 JS 时随输入即时重算。
 */
(() => {
  const calcOf = (q, c, u, f) => {
    const util = Math.min(1, Math.max(0.01, u));
    const need = Math.ceil(q / (c * util));
    const total = need + f;
    const left = total - f;
    return {
      need,
      total,
      left,
      /* 故障后剩下的节点要扛住整个峰值，实际负载率就是 Q ÷（剩余节点数 × 单节点吞吐） */
      load: left > 0 ? q / (left * c) : Infinity,
    };
  };

  const init = (box) => {
    const read = (name) => {
      const el = box.querySelector('[data-sd-calc="' + name + '"]');
      return el ? Number(el.value) : NaN;
    };
    const write = (name, value) => {
      const el = box.querySelector('[data-sd-out="' + name + '"]');
      if (el) el.textContent = value;
    };

    const update = () => {
      const q = read('q');
      const c = read('c');
      const u = read('u') / 100;
      const f = read('f');
      if (![q, c, u, f].every((v) => Number.isFinite(v)) || q <= 0 || c <= 0 || f < 0) return;

      const r = calcOf(q, c, u, f);
      write('need', r.need);
      write('total', r.total);
      write('f', f);
      write('peak', q.toLocaleString('zh-CN'));
      write('load', (r.load * 100).toFixed(1) + '%');
      write('throughput', (r.left * c).toLocaleString('zh-CN'));
      write('throughputAll', (r.total * c).toLocaleString('zh-CN'));

      const warns = [];
      if (f === 0) warns.push('没有预留故障冗余：任一节点故障都会立刻让剩余节点满载。');
      if (r.load > 0.85) warns.push('故障后剩余节点的负载已经超过 85%，没有吸收流量波动的余量。');
      write('warn', warns.join(''));
    };

    box.querySelectorAll('[data-sd-calc]').forEach((el) => {
      el.addEventListener('input', update);
      el.addEventListener('change', update);
    });
    update();
  };

  document.querySelectorAll('.sd-calc').forEach(init);
})();
