// Only exchange layout information and numeric issue IDs with the archive app.
(() => {
  const frame = document.getElementById("debug-archive");
  const status = document.getElementById("archive-loading");
  const url = new URL(frame.dataset.origin);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    status.textContent = "请配置使用 HTTPS 的问题库地址。";
    return;
  }
  const issue = () => /^#issue-\d+$/.test(location.hash) ? location.hash : "";
  const sync = () => frame.contentWindow.postMessage({
    type: "wiki",
    theme: document.body.dataset.mdColorScheme,
    hash: issue(),
    page: location.origin + location.pathname
  }, url.origin);
  const timer = setTimeout(() => {
    status.textContent = "连接超时，请刷新重试或联系管理员检查问题库地址。";
  }, 12000);
  window.addEventListener("message", ({ origin, source, data }) => {
    if (origin !== url.origin || source !== frame.contentWindow || !data) return;
    if (data.type === "ready") {
      clearTimeout(timer);
      status.hidden = true;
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
  frame.src = url.origin + "/";
})();
