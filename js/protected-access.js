/* Client-side hidden gate for protected category pages and archive sections. */
(() => {
  "use strict";

  const configurations = window.PROTECTED_SERIES || {};
  const root = document.documentElement;
  const normalizedPath = location.pathname.replace(/\/+$/, "");
  const categoryMatch = normalizedPath.match(/^\/categories\/([^/]+)$/);
  const categoryKey = categoryMatch && configurations[categoryMatch[1]] ? categoryMatch[1] : null;

  /* 任何页面里带 data-protected-series-link 的入口，点击都先解锁：
   * 首页专题卡、博客面板、专题页的「探索其他专题」、关于我页的专题链接。 */
  function setupGuardedLinksOnPage() {
    const setup = () => {
      const guardedLinks = Array.from(document.querySelectorAll("[data-protected-series-link]"));
      if (!guardedLinks.length) return;
      setupGuardedLinks(guardedLinks);
    };
    /* 脚本可能被延后注入，DOM 已经就绪时要直接装配 */
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setup);
    else setup();
  }

  function storageKey(seriesKey) {
    return "protected-series-unlocked:" + seriesKey;
  }

  function readUnlocked(seriesKey) {
    try {
      return sessionStorage.getItem(storageKey(seriesKey)) === configurations[seriesKey].hash;
    } catch (error) {
      return false;
    }
  }

  function storeUnlocked(seriesKey, hash) {
    try {
      sessionStorage.setItem(storageKey(seriesKey), hash);
    } catch (error) {
      /* Unlock still works for the current page when storage is blocked. */
    }
  }

  function clearUnlocked(seriesKey) {
    try {
      sessionStorage.removeItem(storageKey(seriesKey));
    } catch (error) {
      /* Session storage can be unavailable in privacy modes. */
    }
  }

  function hexToBytes(value) {
    const bytes = new Uint8Array(value.length / 2);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = parseInt(value.slice(index * 2, index * 2 + 2), 16);
    }
    return bytes;
  }

  function bytesToHex(buffer) {
    return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function derivePasswordHash(configuration, password) {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: hexToBytes(configuration.salt),
        iterations: configuration.iterations,
        hash: "SHA-256",
      },
      key,
      256
    );
    return bytesToHex(bits);
  }

  /* 站外页面的解锁对话框 */
  function buildDialog() {
    const existing = document.getElementById("protected-dialog");
    if (existing) return existing;
    const dialog = document.createElement("div");
    dialog.className = "protected-dialog";
    dialog.id = "protected-dialog";
    dialog.hidden = true;
    dialog.innerHTML =
      '<div class="protected-dialog-card" role="dialog" aria-modal="true" aria-labelledby="protected-dialog-title">' +
      '<p class="eyebrow">PROTECTED SERIES</p>' +
      '<p class="protected-dialog-series" data-dialog-series-name></p>' +
      '<h2 id="protected-dialog-title">该专题受密码保护</h2>' +
      '<p class="protected-dialog-lead">输入访问密码后进入专题介绍与文章目录。</p>' +
      '<form autocomplete="off">' +
      '<label for="protected-dialog-password">访问密码</label>' +
      '<div class="protected-dialog-row">' +
      '<input id="protected-dialog-password" name="password" type="password" autocomplete="current-password" required />' +
      '<button type="submit" class="protected-gate-submit">解锁并进入</button>' +
      '</div>' +
      '<p class="protected-gate-error" role="alert" hidden></p>' +
      '</form>' +
      '<p class="protected-dialog-note">解锁状态仅在当前浏览器标签页内有效，关闭标签页后自动重新锁定。</p>' +
      '<button type="button" class="protected-dialog-close">取消</button>' +
      '</div>';
    document.body.appendChild(dialog);
    return dialog;
  }

  /* ---------- 专题页：整页隐藏门禁 ---------- */
  if (categoryKey) {
    const configuration = configurations[categoryKey];

    function markUnlocked() {
      root.classList.add("protected-unlocked");
      const lockButton = document.getElementById("protected-lock-button");
      if (lockButton) lockButton.hidden = false;
    }

    function markLocked() {
      root.classList.remove("protected-unlocked");
      const lockButton = document.getElementById("protected-lock-button");
      if (lockButton) lockButton.hidden = true;
    }

    if (readUnlocked(categoryKey)) markUnlocked();
    else root.classList.add("protected-locked");

    document.addEventListener("DOMContentLoaded", () => {
      const gate = document.getElementById("protected-gate");
      const form = document.getElementById("protected-gate-form");
      if (!gate || !form) return;

      const input = form.querySelector("#protected-gate-password");
      const submit = form.querySelector(".protected-gate-submit");
      const error = document.getElementById("protected-gate-error");
      const name = gate.querySelector("[data-protected-series-name]");
      if (name) name.textContent = configuration.name;

      let busy = false;

      function showError(message) {
        if (!error) return;
        error.textContent = message;
        error.hidden = false;
      }

      function clearError() {
        if (error) error.hidden = true;
      }

      if (!document.getElementById("protected-lock-button")) {
        const lockButton = document.createElement("button");
        lockButton.type = "button";
        lockButton.id = "protected-lock-button";
        lockButton.className = "protected-lock-button";
        lockButton.textContent = "锁定本专题";
        lockButton.hidden = !root.classList.contains("protected-unlocked");
        document.body.appendChild(lockButton);
        lockButton.addEventListener("click", () => {
          clearUnlocked(categoryKey);
          markLocked();
          clearError();
          input.value = "";
          window.scrollTo(0, 0);
          input.focus();
        });
      }

      if (readUnlocked(categoryKey)) markUnlocked();

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy) return;
        clearError();

        const password = input.value;
        if (!password) {
          showError("请输入访问密码。");
          input.focus();
          return;
        }
        if (!window.crypto || !window.crypto.subtle) {
          showError("当前浏览器不支持本地密码校验，请更换现代浏览器后重试。");
          return;
        }

        busy = true;
        submit.disabled = true;
        try {
          const derived = await derivePasswordHash(configuration, password);
          if (derived === configuration.hash) {
            storeUnlocked(categoryKey, derived);
            input.value = "";
            markUnlocked();
            const main = document.getElementById("main");
            if (main) main.focus({ preventScroll: true });
          } else {
            showError("密码不正确，请重试。");
            input.select();
          }
        } catch (error) {
          showError("密码校验失败，请稍后重试。");
        } finally {
          busy = false;
          submit.disabled = false;
        }
      });

      if (!root.classList.contains("protected-unlocked")) {
        input.focus({ preventScroll: true });
      }
    });
    setupGuardedLinksOnPage();
    return;
  }

  /* ---------- 站外页面的受保护专题链接：点击先解锁 ---------- */
  function setupGuardedLinks(guardedLinks) {
    /* 对话框等第一次点击再建，页面本身不留下多余的对话框 */
    let dialog = null;
    let seriesName = null;
    let form = null;
    let input = null;
    let submit = null;
    let error = null;
    let pending = null;
    let busy = false;

    function showError(message) {
      if (!error) return;
      error.textContent = message;
      error.hidden = false;
    }

    function clearError() {
      if (error) error.hidden = true;
    }

    function close() {
      if (!dialog) return;
      dialog.hidden = true;
      pending = null;
      input.value = "";
      clearError();
    }

    async function onSubmit(event) {
      event.preventDefault();
      if (busy || !pending) return;
      const configuration = configurations[pending.key];
      if (!configuration) return;
      clearError();

      const password = input.value;
      if (!password) {
        showError("请输入访问密码。");
        input.focus();
        return;
      }
      if (!window.crypto || !window.crypto.subtle) {
        showError("当前浏览器不支持本地密码校验，请更换现代浏览器后重试。");
        return;
      }

      busy = true;
      submit.disabled = true;
      try {
        const derived = await derivePasswordHash(configuration, password);
        if (derived === configuration.hash) {
          storeUnlocked(pending.key, derived);
          input.value = "";
          window.location.href = pending.href;
        } else {
          showError("密码不正确，请重试。");
          input.select();
        }
      } catch (submitError) {
        showError("密码校验失败，请稍后重试。");
      } finally {
        busy = false;
        submit.disabled = false;
      }
    }

    function ensureDialog() {
      if (dialog) return dialog;
      dialog = buildDialog();
      seriesName = dialog.querySelector("[data-dialog-series-name]");
      form = dialog.querySelector("form");
      input = dialog.querySelector("input");
      submit = dialog.querySelector("button[type='submit']");
      error = dialog.querySelector(".protected-gate-error");
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog || event.target.classList.contains("protected-dialog-close")) close();
      });
      form.addEventListener("submit", onSubmit);
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !dialog.hidden) close();
      });
      return dialog;
    }

    function open(link) {
      const key = link.getAttribute("data-protected-series-link");
      const configuration = configurations[key];
      if (!configuration) return;
      ensureDialog();
      pending = { key, href: link.getAttribute("href") };
      if (seriesName) seriesName.textContent = configuration.name;
      dialog.hidden = false;
      clearError();
      input.focus({ preventScroll: true });
    }

    guardedLinks.forEach((link) => {
      link.addEventListener("click", (event) => {
        const key = link.getAttribute("data-protected-series-link");
        if (readUnlocked(key)) return; // 已解锁，直接进入
        event.preventDefault();
        open(link);
      });
    });
  }

  /* ---------- 归档页阅读目录：按专题分区隐藏门禁 ---------- */
  document.addEventListener("DOMContentLoaded", () => {
    const sections = Array.from(document.querySelectorAll(".protected-archive-section[data-protected-archive]"));
    if (!sections.length) return;

    function unlockSection(seriesKey) {
      const section = sections.find((item) => item.dataset.protectedArchive === seriesKey);
      if (section) section.classList.add("protected-unlocked");
    }

    async function unlockMatchingSeries(password) {
      const results = await Promise.all(
        Object.entries(configurations).map(async ([seriesKey, configuration]) => {
          const derived = await derivePasswordHash(configuration, password);
          return { seriesKey, configuration, derived };
        })
      );
      const matched = results.filter((item) => item.derived === item.configuration.hash);
      matched.forEach((item) => {
        storeUnlocked(item.seriesKey, item.derived);
        unlockSection(item.seriesKey);
      });
      return matched.length > 0;
    }

    sections.forEach((section) => {
      const seriesKey = section.dataset.protectedArchive;
      const configuration = configurations[seriesKey];
      const gate = section.querySelector(".protected-gate--inline");
      if (!configuration || !gate) return;

      const name = gate.querySelector("[data-protected-series-name]");
      if (name) name.textContent = configuration.name;
      if (readUnlocked(seriesKey)) unlockSection(seriesKey);

      const form = gate.querySelector("form");
      const input = gate.querySelector("input");
      const submit = gate.querySelector("button[type='submit']");
      const error = gate.querySelector(".protected-gate-error");
      if (!form || !input || !submit) return;

      let busy = false;

      function showError(message) {
        if (!error) return;
        error.textContent = message;
        error.hidden = false;
      }

      function clearError() {
        if (error) error.hidden = true;
      }

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy) return;
        clearError();

        const password = input.value;
        if (!password) {
          showError("请输入访问密码。");
          input.focus();
          return;
        }
        if (!window.crypto || !window.crypto.subtle) {
          showError("当前浏览器不支持本地密码校验，请更换现代浏览器后重试。");
          return;
        }

        busy = true;
        submit.disabled = true;
        try {
          const matched = await unlockMatchingSeries(password);
          if (matched) {
            input.value = "";
          } else {
            showError("密码不正确，请重试。");
            input.select();
          }
        } catch (error) {
          showError("密码校验失败，请稍后重试。");
        } finally {
          busy = false;
          submit.disabled = false;
        }
      });
    });
  });

  setupGuardedLinksOnPage();
})();
