const link = document.querySelector("[data-ticket]");
if (link && window.opener) {
  window.opener.postMessage({ type: "ticket", ticket: link.dataset.ticket }, location.origin);
  location.replace(link.dataset.target);
} else if (link) {
  link.textContent = "请返回 Wiki，在调试问题汇总页面发起登录。";
} else if (document.getElementById("completed")) {
  window.close();
}
