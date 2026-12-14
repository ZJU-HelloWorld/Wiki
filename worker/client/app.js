import { categories, sections, parseBody, imageLimit } from "../src/shared.js";
import { escape as e, render } from "./markdown.js";

const $ = selector => document.querySelector(selector);
const main = $("main");
const embedded = parent !== window;
const post = data => { if (embedded) parent.postMessage(data, "*"); };
let pageURL = location.origin + location.pathname;
let hash = embedded ? "" : location.hash;
let session = "";
let me, popup, timer, current;
let records = [], revision = 0, page = 1, filter = "全部";
const images = new Set();
const options = list => list.map(t => `<option>${e(t)}</option>`).join("");
const date = iso => new Date(iso).toLocaleDateString("zh-CN");
const user = name => `<span class="author"><img src="https://avatars.githubusercontent.com/${encodeURIComponent(name)}?size=48" alt="">${e(name)}</span>`;
const state = row => row.solved ? '<span class="done">已解决</span>' : '<span class="open">待解决</span>';
const saved = id => me?.favorites.includes(id);
const button = (action, label, style = "") => `<button type="button" data-action="${action}" class="${style}">${label}</button>`;
const tabs = ["全部", "已解决", "待解决", "我的发布", "收藏"];

function notice(text = "") {
  $("#notice").textContent = text;
  $("#notice").hidden = !text;
  if (text) $("#notice").scrollIntoView({ block: "nearest" });
}
function clearImages() {
  images.forEach(src => URL.revokeObjectURL(src));
  images.clear();
}
function screen(html) {
  revision++;
  clearImages();
  notice();
  main.innerHTML = html;
}
function setSession(key) {
  session = key;
  try {
    if (key) sessionStorage.setItem("private-archive", key);
    else sessionStorage.removeItem("private-archive");
  } catch { /* Browsers may disable storage in embedded pages. */ }
}
async function api(path, method = "GET", data) {
  const key = session;
  if (!key) throw new Error("请使用 GitHub 账号登录。");
  const file = data instanceof Blob;
  let response, result;
  try {
    response = await fetch("/api/" + path, {
      method, headers: { Authorization: "Bearer " + key,
        "Content-Type": file ? data.type : "application/json" },
      signal: method === "GET" ? AbortSignal.timeout(15000) : undefined,
      body: file ? data : JSON.stringify(data),
    });
    const image = response.ok && response.headers.get("Content-Type")?.startsWith("image/");
    result = await (image ? response.blob() : response.json());
  } catch {
    if (key === session && [401, 403].includes(response?.status)) lock();
    throw new Error(method === "GET" ? "问题库连接中断或超时，请重新连接。" :
      "未能确认提交结果，请先检查记录，避免重复提交。");
  }
  if (key !== session) throw new Error("登录状态已变更。");
  if (!response.ok) {
    if ([401, 403].includes(response.status)) lock();
    throw new Error(result.error);
  }
  return result;
}
function loadImages(container) {
  for (const img of container.querySelectorAll("img[data-image]")) {
    api("images/" + img.dataset.image).then(blob => {
      if (img.isConnected) {
        img.src = URL.createObjectURL(blob);
        images.add(img.src);
      }
    }).catch(() => { img.alt = "图片暂时无法加载"; });
  }
}

function lock() {
  clearTimeout(timer);
  popup = null;
  setSession("");
  me = current = null;
  records = [];
  filter = "全部";
  page = 1;
  Object.assign(criteria, { search: "", category: "", tag: "", sort: "最近更新" });
  $("#account").replaceChildren();
  screen(`<section class="welcome">
    <svg viewBox="0 0 64 64" aria-hidden="true" width="52" height="52" fill="none" stroke="currentColor" stroke-width="3">
      <rect x="13" y="27" width="38" height="29" rx="6"/><path d="M21 27V16a11 11 0 0 1 22 0v11M32 39v7"/>
    </svg>
    <h2>战队内部问题库</h2>
    <p>请使用能访问 <a href="https://github.com/ZJU-HelloWorld/Debug-Archive" target="_blank" rel="noopener noreferrer">ZJU-HelloWorld/Debug-Archive ↗</a> 的 GitHub 账号。</p>
    ${button("login", "选择 GitHub 账号登录 ↗", "primary")}
    <p class="muted">每次登录都可以在 GitHub 窗口中选择或添加账号。</p>
  </section>`);
}
function login() {
  popup = window.open("/auth/login", "_blank", "popup,width=640,height=750");
  if (!popup) throw new Error("浏览器拦截了登录窗口，请允许本站弹出窗口。");
  notice("请在 GitHub 窗口中选择账号并完成授权。");
}
async function resume(deadline) {
  const profile = await api("me");
  if (profile.pending) {
    if (Date.now() >= deadline) {
      lock();
      return notice("登录已超时，请重试。");
    }
    timer = setTimeout(() => resume(deadline).catch(report), 2000);
    return;
  }
  me = profile;
  $("#account").innerHTML = `<span class="muted">内部资料 · 已验证仓库权限</span><div>${user(me.login)}${button("logout", "退出", "link")}</div>`;
  await refresh();
}
function enrich(row) {
  return { ...row, fields: parseBody(row.body) };
}
async function refresh() {
  if (!me) return;
  screen('<p role="status">正在读取问题库…</p>');
  const request = revision;
  const all = new Map();
  for (let i = 1; ; i++) {
    const result = await api("issues?page=" + i);
    if (request !== revision) return;
    for (const row of result.items) all.set(row.number, enrich(row));
    if (!result.more) break;
  }
  records = [...all.values()];
  await showRoute();
}
async function showRoute() {
  if (!me) return;
  const id = Number(/^#issue-(\d+)$/.exec(hash)?.[1]);
  if (id) {
    const row = records.find(r => r.number === id);
    await detail(row || enrich(await api("issues/" + id)));
  } else list();
}
function navigate(id = "") {
  hash = id ? "#issue-" + id : "";
  if (embedded) post({ type: "navigate", hash });
  else history.pushState(null, "", pageURL + hash);
  window.scrollTo(0, 0);
  return showRoute();
}

const criteria = { search: "", category: "", tag: "", sort: "最近更新" };
function list() {
  current = null;
  const tags = [...new Set(records.flatMap(r => r.fields.tags))].sort();
  const solved = records.filter(r => r.solved).length;
  screen(`<div class="tools">
      <input id="search" type="search" placeholder="搜索标题、报错信息、解决方法…" aria-label="搜索问题">
      ${button("refresh", "刷新")}${button("new", "＋ 发布问题", "primary")}
    </div>
    <div class="tabs">${tabs.map(t => button("tab", t, t === filter ? "selected" : "")).join("")}</div>
    <div class="tools filters">
      <select id="category" aria-label="分类"><option value="">全部分类</option>${options(categories)}</select>
      <select id="tag" aria-label="标签"><option value="">全部标签</option>${options(tags)}</select>
      <select id="sort" aria-label="排序">${options(["最近更新","最新发布","最多讨论"])}</select>
      <span class="muted">共 ${records.length} 条 · 已解决 ${solved} 条</span>
    </div><div id="results"></div>`);
  for (const key of Object.keys(criteria)) {
    const input = $("#" + key);
    input.value = criteria[key];
    if (input.selectedIndex === -1) input.selectedIndex = 0;
    criteria[key] = input.value;
    input.oninput = () => { criteria[key] = input.value; page = 1; results(); };
  }
  results();
}
function badges(fields) {
  return [fields.category, ...fields.tags].map(t => `<span class="tag">${e(t)}</span>`).join("");
}
function results() {
  const { search, category, tag, sort } = criteria;
  const words = search.trim().toLowerCase().split(/\s+/);
  const rows = records.filter(row => {
    const f = row.fields;
    if (category && f.category !== category || tag && !f.tags.includes(tag)) return false;
    if (filter === "已解决" && !row.solved || filter === "待解决" && row.solved ||
        filter === "我的发布" && row.authorId !== me?.id || filter === "收藏" && !saved(row.number)) return false;
    const text = [row.title, row.author, row.body, row.number].join(" ").toLowerCase();
    return words.every(w => text.includes(w));
  }).sort((a,b) => Number(b.pinned) - Number(a.pinned) ||
    (sort === "最多讨论" ? b.comments - a.comments : sort === "最新发布"
      ? b.number - a.number : b.updated.localeCompare(a.updated)));
  const total = Math.max(1, Math.ceil(rows.length / 10));
  page = Math.min(page, total);
  $("#results").innerHTML = rows.slice((page-1)*10, page*10).map(row => `
    <article><div class="line">${state(row)}
      <button class="title" data-id="${row.number}">${row.pinned ? "置顶 · " : ""}${e(row.title)}</button>
    </div>
    <p class="excerpt">${e(row.fields.problem.replace(/!\[[^\]]*\]\(archive-image:[\w-]{43}\)/g, " [图片] ").slice(0, 190))}</p>
    <div class="line">${badges(row.fields)}</div>
    <footer>${user(row.author)}<span>更新于 ${date(row.updated)}</span><span>${row.comments} 条评论</span></footer>
    </article>`).join("") +
    (rows.length ? "" : '<p class="welcome">暂无符合条件的问题</p>') +
    (total > 1 ? `<nav>${page>1 ? button("prev","上一页") : ""}${page} / ${total}${page<total ? button("next","下一页") : ""}</nav>` : "");
}

function sectionsHtml(data) {
  return Object.entries(sections).filter(([k]) => data[k]?.trim()).map(([k,title]) =>
    `<section class="markdown ${k}"><h3>${title}</h3>${render(data[k])}</section>`).join("");
}
function uploadButton() {
  return `<label class="upload">插入图片<input id="upload" type="file" accept="image/jpeg,image/png" hidden></label>
    <small>支持 Markdown、粘贴 PNG 或 JPG（≤ 2 MB）</small>`;
}
async function detail(row) {
  current = row;
  const similar = records.filter(r => r.number !== row.number &&
    r.fields.tags.some(t => row.fields.tags.includes(t))).slice(0, 3);
  screen(`<div class="line">${button("back", "← 全部问题", "link")}
    ${button("share", "复制链接") }${button("star", saved(row.number) ? "取消收藏" : "收藏")}
    ${button("export", "导出 Markdown")}
    ${me?.admin ? button("pin", row.pinned ? "取消置顶" : "置顶") : ""}
    ${me && (me.admin || row.authorId === me.id) ? button("edit", "编辑 / 更新状态", "primary") : ""}
    </div>
    <article><div class="line">${state(row)}<h2>${e(row.title)}</h2></div>
      <footer>${user(row.author)} 发布于 ${date(row.created)} · 更新于 ${date(row.updated)}</footer>
      <div class="line">${badges(row.fields)}</div>
      ${sectionsHtml(row.fields)}
    </article>
    ${similar.length ? "<h3>相同标签的问题</h3>" + similar.map(r => `<button class="link related" data-id="${r.number}">${e(r.title)}</button>`).join("") : ""}
    <h3>讨论与补充</h3><div id="comments"></div>
    <form id="comment"><p class="muted">评论会以你的 GitHub 账号写入私有问题库。</p><textarea name="body" rows="4" maxlength="60000" required placeholder="补充解决方法或参与讨论" aria-label="评论"></textarea>
    <div class="line">${uploadButton()}<button class="primary">发布评论</button></div></form>`);
  const request = revision;
  bindUpload($("#comment"), "body");
  loadImages(main);
  for (let i = 1; ; i++) {
    const result = await api("issues/" + row.number + "/comments?page=" + i);
    if (revision !== request) return;
    result.items.forEach(addComment);
    if (!result.more) break;
  }
}
function addComment(item) {
  const block = document.createElement("article");
  block.innerHTML = `<footer>${user(item.author)} ${date(item.created)} ${button("reply","回复","link")}</footer>
    <div class="markdown">${render(item.body)}</div>`;
  block.querySelector("button").onclick = () => {
    const field = $("#comment textarea");
    field.value = "@" + item.author + " " + field.value;
    field.focus();
  };
  $("#comments").append(block);
  loadImages(block);
}

function editor(row) {
  const f = row?.fields || {};
  post({ type:"navigate", hash });
  screen(`<h2>${row ? "编辑调试记录" : "发布调试问题"}</h2>
  <form id="editor">
    <p class="muted">本记录将以你的 GitHub 账号写入私有问题库。请先移除日志和截图中的密钥及个人信息。</p>
    <label>问题标题 *<input name="title" required maxlength="180" value="${e(row?.title)}" placeholder="简述现象或关键报错"></label>
    <div class="tools">
      <label>所属分类<select name="category">${options(categories)}</select></label>
      <label>问题状态<select name="status">${options(["待解决", "已解决"])}</select></label>
      <label>标签<input name="tags" value="${e(f.tags?.join(" "))}" placeholder="空格分隔，最多 6 个"></label>
    </div>
    <div class="line">${uploadButton()}</div>
    ${Object.entries(sections).map(([k,title]) => `<label>${title}${k === "problem" ? " *" : ""}
      <textarea name="${k}" rows="${k === "environment" ? 2 : 5}" maxlength="60000" ${k === "problem" ? "required" : ""}>${e(f[k])}</textarea></label>`).join("")}
    <div id="preview" hidden></div>
    <div class="line">${button("cancel","取消") }${button("preview","预览")}<button class="primary">${row ? "保存修改" : "发布问题"}</button></div>
  </form>`);
  const form = $("#editor");
  form.elements.category.value = f.category || categories[0];
  form.elements.status.value = row?.solved ? "已解决" : "待解决";
  form.elements.status.onchange = () => {
    form.elements.solution.required = form.elements.status.value === "已解决";
    form.elements.solution.placeholder = form.elements.solution.required ? "已解决的问题必须填写解决方法" : "可稍后补充";
  };
  form.elements.status.onchange();
  bindUpload(form, "problem");
}
function bindUpload(form, field) {
  let target = form.elements[field], uploading = false;
  form.onfocusin = ev => { if (ev.target.matches("textarea")) target = ev.target; };
  async function upload(file) {
    if (!file || uploading) return;
    if (file.size > imageLimit) return notice("请上传不超过 2 MB 的图片。");
    const area = target;
    const submit = form.querySelector("button.primary");
    uploading = submit.disabled = true;
    try {
      notice("正在上传图片…");
      const { id } = await api("images", "POST", file);
      area.setRangeText("![截图](archive-image:" + id + ")", area.selectionStart, area.selectionEnd, "end");
      area.focus();
      notice();
    } finally { uploading = submit.disabled = false; }
  }
  $("#upload").onchange = ev => upload(ev.target.files[0]).catch(report);
  form.onpaste = ev => {
    if (ev.target.matches("textarea") && ev.clipboardData.files.length) {
      ev.preventDefault();
      upload(ev.clipboardData.files[0]).catch(report);
    }
  };
}
function fields(form) {
  const data = Object.fromEntries(new FormData(form));
  data.tags = data.tags.split(/[\s,，]+/).filter(Boolean);
  data.solved = data.status === "已解决";
  data.updated = current?.updated;
  return data;
}
async function submit(form) {
  notice();
  const request = revision;
  const id = current?.number;
  if (form.id === "comment") {
    const comment = await api("issues/" + id + "/comments", "POST", { body: form.elements.body.value });
    if (request !== revision) return;
    addComment(comment);
    current.comments++;
    form.reset();
    return;
  }
  const data = fields(form);
  const row = enrich(await api(id ? "issues/" + id : "issues", id ? "PATCH" : "POST", data));
  if (request !== revision) return;
  records = [row, ...records.filter(r => r.number !== row.number)];
  await navigate(row.number);
  if (row.warning) notice(row.warning);
}
function exportRecord() {
  const text = "# " + current.title + "\n\n作者 @" + current.author + "\n\n" + current.body;
  const url = URL.createObjectURL(new Blob([text], { type:"text/markdown" }));
  const link = document.createElement("a");
  link.download = "issue-" + current.number + ".md";
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function report(err) {
  notice(err.message || "加载失败，请稍后重试。");
  if (!session || (me && main.querySelector("button"))) return;
  const controls = me ? button("refresh", "重新加载") + button("back", "返回列表")
    : button("reconnect", "重新连接", "primary") + button("logout", "退出");
  main.innerHTML = controls +
      ' <a href="https://github.com/ZJU-HelloWorld/Debug-Archive/issues" target="_blank" rel="noopener noreferrer">在 GitHub 查看私有 Issues ↗</a>';
}
async function action(b) {
  if (b.dataset.id) return navigate(Number(b.dataset.id));
  switch (b.dataset.action) {
    case "login": return login();
    case "reconnect": return restore();
    case "logout": {
      const key = session;
      lock();
      const response = await fetch("/api/logout", { method: "POST", headers: { Authorization: "Bearer " + key } });
      if (!response.ok) notice("已退出本页，但未能注销服务器会话。");
      break;
    }
    case "refresh": return refresh();
    case "new": return editor(null);
    case "edit": {
      // GitHub also changes updated_at when someone posts a comment.
      const request = revision;
      const latest = enrich(await api("issues/" + current.number));
      if (request !== revision) return;
      current = latest;
      return editor(current);
    }
    case "cancel": return showRoute();
    case "back": return navigate();
    case "tab": filter = b.textContent; page = 1; return list();
    case "prev": case "next":
      page += b.dataset.action === "next" ? 1 : -1;
      results(); $("#search").scrollIntoView(); break;
    case "preview": {
      const preview = $("#preview");
      preview.hidden = !preview.hidden;
      b.textContent = preview.hidden ? "预览" : "关闭预览";
      preview.innerHTML = preview.hidden ? "" : sectionsHtml(fields($("#editor")));
      if (!preview.hidden) { loadImages(preview); preview.scrollIntoView(); }
      break;
    }
    case "star":
      me.favorites = await api("favorites", "POST", { number: current.number, saved: !saved(current.number) });
      b.textContent = saved(current.number) ? "取消收藏" : "收藏";
      break;
    case "pin":
      await api("issues/" + current.number + "/pin", "POST", { pinned: !current.pinned });
      return refresh();
    case "share":
      await navigator.clipboard.writeText(pageURL + hash);
      notice("已复制问题链接。"); break;
    case "export": exportRecord(); break;
  }
}
document.addEventListener("click", ev => {
  const b = ev.target.closest("[data-action], [data-id]");
  if (b) action(b).catch(report);
});
document.addEventListener("submit", ev => {
  ev.preventDefault();
  const form = ev.target;
  if (form.ariaBusy === "true" || form.querySelector("button.primary").disabled) return;
  form.ariaBusy = "true";
  submit(form).catch(report).finally(() => { form.ariaBusy = "false"; });
});
window.addEventListener("message", ev => {
  const d = ev.data;
  if (popup && ev.source === popup && ev.origin === location.origin && d?.type === "ticket") {
    clearTimeout(timer);
    setSession(d.ticket);
    resume(Date.now() + 600000).catch(report);
  }
  if (embedded && ev.source === parent && d?.type === "wiki" && /^(#issue-\d+)?$/.test(d.hash)) {
    document.documentElement.dataset.theme = d.theme;
    if (new URL(d.page).origin === ev.origin) pageURL = d.page;
    if (hash !== d.hash) {
      hash = d.hash;
      if (me && main.querySelector("button")) showRoute().catch(report);
    }
  }
});
window.onpopstate = () => { hash = location.hash; if (me && main.querySelector("button")) showRoute().catch(report); };
new ResizeObserver(() => post({ type: "height", height: $("#archive").offsetHeight })).observe($("#archive"));
post({ type: "ready" });
function restore() {
  if (!session) return lock();
  screen('<p role="status">正在验证问题库访问权限…</p>');
  resume(Date.now() + 600000).catch(report);
}
function restoreTab() {
  try { session = sessionStorage.getItem("private-archive") || ""; } catch {}
  restore();
}
restoreTab();
// Discard private views before entering the back/forward cache. Revalidate the
// session on return without reloading the cross-origin iframe and its assets.
window.addEventListener("pagehide", event => {
  if (!event.persisted) return;
  clearTimeout(timer);
  me = current = popup = null;
  records = [];
  $("#account").replaceChildren();
  screen("");
});
window.addEventListener("pageshow", event => { if (event.persisted) restoreTab(); });
