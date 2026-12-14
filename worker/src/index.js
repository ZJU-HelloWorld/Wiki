import { DurableObject } from "cloudflare:workers";
import { authPopup } from "./auth.js";
import { api } from "./api.js";
import { Problem, check } from "./github.js";
import { imageLimit } from "./shared.js";

// Each session, private attachment and collection of favorites uses its own object.
export class ArchiveStore extends DurableObject {
  async get() {
    const entry = await this.ctx.storage.get("value");
    if (entry && (!entry.until || entry.until > Date.now())) return entry.data;
    return null;
  }
  async put(data, ttl) {
    const until = ttl ? Date.now() + ttl * 1000 : null;
    await this.ctx.storage.put("value", { data, until });
    if (until) await this.ctx.storage.setAlarm(until);
  }
  async clear() { await this.ctx.storage.deleteAll(); }
  async alarm() {
    if (!(await this.get())) await this.clear();
  }
  async favorite(number, saved) {
    const ids = new Set(await this.get());
    if (saved) ids.add(number);
    else ids.delete(number);
    await this.put([...ids]);
    return [...ids];
  }
  async upload(bytes, type) {
    const size = 100 * 1024;
    const parts = Math.ceil(bytes.byteLength / size);
    for (let i = 0; i < parts; i++) {
      await this.ctx.storage.put(String(i), bytes.slice(i * size, (i + 1) * size));
    }
    await this.put({ type, parts });
  }
  async image() {
    const info = await this.get();
    if (!info) return null;
    const parts = [];
    for (let i = 0; i < info.parts; i++) parts.push(await this.ctx.storage.get(String(i)));
    return { type: info.type, bytes: await new Blob(parts).arrayBuffer() };
  }
}

async function route(req, url, env) {
  if (req.method === "GET" && ["/auth/login", "/auth/callback"].includes(url.pathname)) {
    return authPopup(url, req, env);
  }
  if (url.pathname.startsWith("/api/")) {
    const origin = req.headers.get("Origin");
    check(!origin || origin === url.origin, 403, "拒绝跨站请求。");
    check(Number(req.headers.get("Content-Length") || 0) <= imageLimit, 413, "请求内容过大。");
    const data = await api(req, url, env);
    return data instanceof Response ? data : Response.json(data);
  }
  return env.ASSETS.fetch(req);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    let res;
    try {
      res = await route(req, url, env);
    } catch (error) {
      const known = error instanceof Problem;
      res = Response.json({ error: known ? error.message : "服务暂时不可用，请稍后重试。" },
        { status: known ? error.status : 502 });
    }
    const out = new Response(res.body, res);
    const parent = url.pathname.startsWith("/auth/") ? "'none'" : new URL(env.WIKI_ORIGIN).origin;
    out.headers.set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; " +
      "img-src blob: https://avatars.githubusercontent.com; connect-src 'self'; frame-ancestors " +
      parent + "; base-uri 'none'; form-action 'none'");
    // Only the static shell is reusable across Wiki visits. Never cache OAuth,
    // sessions, API results (including images), or error responses.
    const shell = req.method === "GET" && res.status === 200 &&
      ["/", "/app.js", "/app.css"].includes(url.pathname);
    out.headers.set("Cache-Control", shell ? "private, max-age=300" : "private, no-store");
    out.headers.set("X-Robots-Tag", "noindex, nofollow");
    out.headers.set("X-Content-Type-Options", "nosniff");
    out.headers.set("Referrer-Policy", "no-referrer");
    return out;
  },
};
