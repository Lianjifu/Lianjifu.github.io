/* Client-side hidden gate for protected category pages and archive sections. */
(() => {
  "use strict";

  const configurations = window.PROTECTED_SERIES || {};
  const root = document.documentElement;
  const normalizedPath = location.pathname.replace(/\/+$/, "");
  const categoryMatch = normalizedPath.match(/^\/categories\/([^/]+)$/);
  const categoryKey = categoryMatch && configurations[categoryMatch[1]] ? categoryMatch[1] : null;
  const isArchives = normalizedPath === "/archives";

  if (!categoryKey && !isArchives) return;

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
    return;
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
})();
