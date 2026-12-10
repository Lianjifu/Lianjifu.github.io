/* 「DeepSeek Harness 源码剖析」专题的交互台。
 *
 * 点图上的节点，左边的实现代码跟着换；没有 JS 时所有代码块默认可见，脚本只做切换。
 */
(() => {
  const reducedMotion = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const initLab = (lab) => {
    const panels = [...lab.querySelectorAll('[data-code]')];
    const picks = [...lab.querySelectorAll('[data-pick]')];
    if (!panels.length) return;

    const select = (key) => {
      let hit = false;
      panels.forEach((panel) => {
        const on = panel.getAttribute('data-code') === key;
        panel.classList.toggle('is-on', on);
        if (on) hit = true;
      });
      if (!hit) return;
      picks.forEach((el) => el.classList.toggle('is-on', el.getAttribute('data-pick') === key));
      lab.setAttribute('data-current', key);
    };

    picks.forEach((el) => {
      const key = el.getAttribute('data-pick');
      el.addEventListener('click', () => select(key));
      el.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select(key);
        }
      });
    });

    lab.setAttribute('data-ready', '1');

    const current = panels.filter((p) => p.classList.contains('is-on'))[0] || panels[0];
    current.classList.add('is-on');
    select(current.getAttribute('data-code'));

    const btn = lab.querySelector('.dsh-lab-play');
    const svg = lab.querySelector('svg');
    if (btn && svg) {
      const setPaused = (paused) => {
        if (paused) {
          if (svg.pauseAnimations) svg.pauseAnimations();
        } else if (svg.unpauseAnimations) {
          svg.unpauseAnimations();
        }
        btn.setAttribute('data-paused', paused ? '1' : '0');
        btn.textContent = paused ? '播放动画' : '暂停动画';
        /* CSS 里的流动虚线也要一起停，否则按钮只停住光点 */
        lab.classList.toggle('is-paused', paused);
      };
      btn.addEventListener('click', () => setPaused(btn.getAttribute('data-paused') !== '1'));
      if (reducedMotion()) setPaused(true);
    } else if (svg && reducedMotion()) {
      if (svg.pauseAnimations) svg.pauseAnimations();
    }
  };

  const start = () => document.querySelectorAll('.dsh-lab').forEach(initLab);
  if (document.readyState !== 'loading') start();
  else document.addEventListener('DOMContentLoaded', start);
})();
