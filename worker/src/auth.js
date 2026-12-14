import { authorize, check, Problem } from "./github.js";

const base64url = bytes => btoa(String.fromCharCode(...bytes))
  .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
export const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export const validKey = key => /^[\w-]{43}$/.test(key || "");
export const store = (env, key) => env.STORE.getByName(key);
// Sessions from the public Wiki deployment must never authorize private reads.
export const loginSession = (env, ticket) =>
  store(env, "private-login:" + env.ORG + "/" + env.REPO + ":" + ticket);
const cookie = "hw_private_login";

function page(message, headers = {}) {
  return new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>登录调试问题库</title>' +
    '<body><p>' + message + '</p><script src="/login.js"></script></body></html>', {
    headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
  });
}

// Only the popup receives a first-party cookie. The embedded app uses a random,
// tab-scoped session ID, so third-party cookie blocking does not break login.
export async function authPopup(url, req, env) {
  if (!env.CLIENT_ID || !env.CLIENT_SECRET) return page("管理员尚未配置 GitHub App。");
  const callback = url.origin + "/auth/callback";
  const cookieAttr = "; Path=/auth; HttpOnly; SameSite=Lax" + (url.protocol === "https:" ? "; Secure" : "");
  if (url.pathname === "/auth/login") {
    const ticket = random(), state = random(), verifier = random();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const params = new URLSearchParams({
      client_id: env.CLIENT_ID, redirect_uri: callback, state, prompt: "select_account",
      code_challenge: base64url(new Uint8Array(digest)), code_challenge_method: "S256",
    });
    const target = "https://github.com/login/oauth/authorize?" + params;
    await loginSession(env, ticket).put({ pending: true }, 600);
    return page('<span data-ticket="' + ticket + '" data-target="' + target.replaceAll("&", "&amp;") +
      '">正在跳转至 GitHub…</span>', {
      "Set-Cookie": cookie + "=" + [ticket, state, verifier].join(".") + "; Max-Age=600" + cookieAttr,
    });
  }
  const value = (req.headers.get("cookie") || "").split(/;\s*/).find(v => v.startsWith(cookie + "="));
  const [ticket, state, verifier] = (value || "").slice(cookie.length + 1).split(".");
  check(validKey(ticket) && validKey(verifier) && validKey(state) && url.searchParams.get("state") === state,
    400, "授权校验失败，请关闭窗口重新登录。");
  const session = loginSession(env, ticket);
  check((await session.get())?.pending, 400, "授权已失效。");
  let failure = "无法向 GitHub 兑换授权码，请稍后重新登录。";
  try {
    const code = url.searchParams.get("code");
    check(code, 400, "已取消授权。");
    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST", redirect: "manual", headers: { Accept: "application/json" },
      body: new URLSearchParams({
        client_id: env.CLIENT_ID, client_secret: env.CLIENT_SECRET, code,
        redirect_uri: callback, code_verifier: verifier,
      }),
    });
    check(response.ok, 502, failure);
    const result = await response.json();
    check(result.access_token, 401, "GitHub 授权失败，请重新登录。");
    failure = "无法核实 GitHub 账号和仓库权限，请稍后重新登录。";
    await authorize(env, result.access_token, { diagnoseLogin: true });
    failure = "无法保存登录会话，请稍后重试。";
    await session.put({ token: result.access_token }, Math.min(result.expires_in || 28800, 28800));
  } catch (error) {
    await session.put({ error: error instanceof Problem ? error.message : failure }, 60);
  }
  return page('<span id="completed">授权流程已结束，请返回 Wiki 查看结果。</span>', {
    "Set-Cookie": cookie + "=; Max-Age=0" + cookieAttr,
  });
}
