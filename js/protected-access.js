/* Client-side hidden gate for protected category pages. */
(() => {
  "use strict";

  const configurations = window.PROTECTED_SERIES || {};
  const match = location.pathname.replace(/\/+$/, "").match(/^\/categories\/([^/]+)$/);
  const seriesKey = match && configurations[match[1]] ? match[1] : null;
  if (!seriesKey) return;

  const configuration = configurations[seriesKey];
  const root = document.documentElement;
  const storageKey = "protected-series-unlocked:" + seriesKey;

  function readUnlocked() {
    try {
      return sessionStorage.getItem(storageKey) === configuration.hash;
    } catch (error) {
      return false;
    }
  }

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

  if (readUnlocked()) markUnlocked();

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

  async function derivePasswordHash(password) {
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
        try {
          sessionStorage.removeItem(storageKey);
        } catch (error) {
          /* Session storage can be unavailable in privacy modes. */
        }
        markLocked();
        clearError();
        input.value = "";
        window.scrollTo(0, 0);
        input.focus();
      });
    }

    if (readUnlocked()) markUnlocked();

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
        const derived = await derivePasswordHash(password);
        if (derived === configuration.hash) {
          try {
            sessionStorage.setItem(storageKey, derived);
          } catch (error) {
            /* Unlock still works for the current page when storage is blocked. */
          }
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
})();
