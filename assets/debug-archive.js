// Only exchange layout information and numeric issue IDs with the archive app.
(() => {
  let frame = document.getElementById("debug-archive");
  const status = document.getElementById("archive-loading");
  const panel = document.getElementById("archive-connection") || status;
  const retry = document.getElementById("archive-retry");
  const url = new URL(frame.dataset.origin);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    status.textContent = "请配置使用 HTTPS 的问题库地址。";
    if (retry) retry.hidden = true;
    return;
  }
  const issue = () => /^#issue-\d+$/.test(location.hash) ? location.hash : "";
  let ready = false, timer;
  const sync = () => ready && frame.contentWindow.postMessage({
    type: "wiki",
    theme: document.body.dataset.mdColorScheme,
    hash: issue(),
    page: location.origin + location.pathname
  }, url.origin);
  // Cross-origin frames can fire "load" on a browser error page too. Only
  // reveal the frame once the current instance confirms it has started.
  function connect(secondAttempt = false) {
    if (ready) return;
    clearTimeout(timer);
    if (frame.hasAttribute("src")) {
      const next = frame.cloneNode(false);
      frame.replaceWith(next);
      frame = next;
    } else {
      frame.src = url.origin + "/";
    }
    status.textContent = secondAttempt ? "连接较慢，正在自动重试…" : "正在连接调试问题库…";
    timer = setTimeout(() => {
      if (!secondAttempt) return connect(true);
      status.textContent = "连接问题库超时。请重新连接，或直接在 GitHub 查看记录。";
    }, 12000);
  }
  retry?.addEventListener("click", () => connect());
  window.addEventListener("online", () => connect());
  window.addEventListener("message", ({ origin, source, data }) => {
    if (origin !== url.origin || source !== frame.contentWindow || !data) return;
    if (data.type === "ready") {
      clearTimeout(timer);
      ready = true;
      panel.style.display = "none";
      frame.style.display = "block";
      sync();
    }
    if (data.type === "height" && Number.isFinite(data.height)) {
      frame.style.height = Math.max(260, data.height + 8) + "px";
    }
    if (data.type === "navigate" && /^(#issue-\d+)?$/.test(data.hash)) {
      if (issue() !== data.hash) history.pushState(null, "", location.pathname + data.hash);
      window.scrollTo(0, 0);
    }
  });
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ["data-md-color-scheme"] });
  window.addEventListener("popstate", sync);
  connect();
})();
