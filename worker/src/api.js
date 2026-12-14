import { loginSession, validKey, random, store } from "./auth.js";
import { authorize, issues, check } from "./github.js";
import { imageLimit } from "./shared.js";

// Keep the entire data API behind a single session and repository check.
export async function api(req, url, env) {
  const path = url.pathname;
  const method = req.method;
  const key = req.headers.get("Authorization")?.match(/^Bearer ([\w-]{43})$/)?.[1];
  check(validKey(key), 401, "请登录后访问。");
  const session = loginSession(env, key);
  if (path === "/api/logout" && method === "POST") {
    await session.clear();
    return { ok: true };
  }
  const entry = await session.get();
  if (path === "/api/me" && entry?.pending) return { pending: true };
  check(entry?.token, 401, entry?.error || "会话已过期，请重新登录。");
  const ctx = await authorize(env, entry.token);
  // A repository recreated under the same name must not inherit old attachments.
  const favorites = store(env, "private-stars:" + ctx.repoId + ":" + ctx.user.id);
  const imageKey = "private-image:" + ctx.repoId + ":";
  if (method === "GET" && path === "/api/me") {
    return { ...ctx.user, favorites: await favorites.get() || [] };
  }
  if (method === "GET" && path.startsWith("/api/images/")) {
    const id = path.slice("/api/images/".length);
    check(validKey(id), 404, "图片不存在。");
    const image = await store(env, imageKey + id).image();
    check(image, 404, "图片不存在。");
    return new Response(image.bytes, { headers: { "Content-Type": image.type } });
  }
  if (path === "/api/images" && method === "POST") {
    const bytes = await req.arrayBuffer();
    check(bytes.byteLength <= imageLimit, 413, "请上传不超过 2 MB 的图片。");
    const sig = [...new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 8))].join(",");
    const type = sig === "137,80,78,71,13,10,26,10" ? "image/png" :
      sig.startsWith("255,216,255,") ? "image/jpeg" : null;
    check(type, 400, "仅支持 PNG 和 JPEG。");
    const id = random();
    await store(env, imageKey + id).upload(bytes, type);
    return { id };
  }
  const input = method === "GET" ? null : await req.json().catch(() => null);
  check(method === "GET" || (input && typeof input === "object"));
  if (path === "/api/favorites" && method === "POST") {
    check(Number.isSafeInteger(input.number) && input.number > 0 && typeof input.saved === "boolean");
    return favorites.favorite(input.number, input.saved);
  }
  return issues(ctx, method, url, input);
}
