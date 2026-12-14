import test from "node:test";
import assert from "node:assert/strict";
import { api as requestApi } from "../src/api.js";
import { authorize, issues, validate } from "../src/github.js";
import { authPopup } from "../src/auth.js";
import { parseBody } from "../src/shared.js";
import { render } from "../client/markdown.js";

const user = { login: "alice", id: 42 };
const ctx = { root: "/repos/test/Debug-Archive", user, token: "user-token" };
const privateRepo = { id: 78, visibility: "private", private: true, has_issues: true, permissions: { pull: true } };
const draft = {
  title: "构建失败", category: "开发环境", tags: ["C++", "CMake"], environment: "Windows",
  problem: "Cannot find file\n\n## 原因分析", cause: "目录变更", solution: "更新路径", solved: true,
};
const existing = {
  id: 1001, number: 1, comments: 0, user, state: "open", labels: [], updated_at: "v1",
  body: validate(draft).body, title: draft.title,
};
const api = suffix => new URL("https://test/api/issues" + suffix);
const env = { ORG: "test", REPO: "Debug-Archive", CLIENT_ID: "id", CLIENT_SECRET: "secret" };

test("Markdown fields round-trip with CRLF, code and heading text", () => {
  const record = parseBody(existing.body.replaceAll("\n", "\r\n"));
  const { title, solved, ...fields } = draft;
  assert.deepEqual(record, fields);
  assert.equal(parseBody("legacy markdown").problem, "legacy markdown");
  assert.throws(() => validate({ ...draft, solution: " " }), { status: 400 });
  assert.throws(() => validate({ ...draft, tags: ["<script>"] }), { status: 400 });
  assert.throws(() => validate({ ...draft, problem: "<!--hw:solution-->" }), { status: 400 });
});

test("Markdown escapes HTML, hides external images and highlights code", () => {
  const html = render('<script>alert(1)</script>\n\n![x](https://example.com/x)\n\n[x](javascript:alert(1))');
  assert.doesNotMatch(html, /<script|<img|href="javascript/i);
  assert.match(render("![图片](archive-image:" + "a".repeat(43) + ")"), /<img data-image/);
  assert.match(render("```cpp\nint i;\n```"), /hljs/);
});

test("a private repository reader can sign in with no organization permission", async t => {
  const paths = [];
  const repo = { ...privateRepo };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer user-token");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "manual");
    paths.push(new URL(url).pathname);
    if (url === "https://api.github.com/user") return Response.json({ ...user, site_admin: true });
    assert.equal(url, "https://api.github.com" + ctx.root);
    return Response.json(repo);
  });
  const reader = await authorize(env, ctx.token);
  assert.deepEqual(reader.user, { ...user, admin: false });
  assert.deepEqual(paths, ["/user", ctx.root]);
  repo.permissions = { pull: true, admin: true };
  assert.equal((await authorize(env, ctx.token)).user.admin, true);
});

test("do not follow a redirect or treat its body as a GitHub user", async t => {
  const network = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://api.github.com/user");
    assert.equal(init.redirect, "manual");
    return Response.redirect("https://example.invalid/", 302);
  });
  await assert.rejects(authorize(env, ctx.token), { status: 502 });
  assert.equal(network.mock.callCount(), 1);
});

test("reject invalid identity, missing read permission, public or internal repositories and disabled Issues", async t => {
  let account = {};
  const repo = { ...privateRepo };
  t.mock.method(globalThis, "fetch", async url => {
    if (url === "https://api.github.com/user") return Response.json(account);
    assert.equal(url, "https://api.github.com" + ctx.root);
    return Response.json(repo);
  });
  await assert.rejects(authorize(env, ctx.token), { status: 403 });
  account = user;
  for (const override of [{ visibility: "public", private: false }, { visibility: "internal" },
    { has_issues: false }, { permissions: { pull: false } }, { permissions: undefined },
    { permissions: { pull: "false", admin: true } }, { permissions: {} }]) {
    Object.assign(repo, privateRepo, override);
    await assert.rejects(authorize(env, ctx.token), { status: 403 });
  }
});

test("reject forged OAuth state, keep token server-side and check PKCE", async t => {
  let data;
  const session = { put: async v => { data = v; }, get: async () => data };
  const config = { ...env, STORE: { getByName: () => session } };
  const login = new URL("https://archive.example/auth/login");
  const start = await authPopup(login, new Request(login), config);
  const cookie = start.headers.get("set-cookie").split(";")[0];
  assert.match(start.headers.get("set-cookie"), /HttpOnly.*Secure/);
  const [, state, verifier] = cookie.split(".");
  const html = await start.text();
  const target = new URL(html.match(/data-target="([^"]+)"/)[1].replaceAll("&amp;", "&"));
  assert.equal(target.searchParams.get("prompt"), "select_account");
  assert.equal(target.searchParams.has("login"), false);
  assert.ok(html.includes("code_challenge_method=S256"));
  assert.ok(!html.includes(verifier));
  const callback = new URL("https://archive.example/auth/callback?code=test&state=wrong");
  const req = new Request(callback, { headers: { cookie } });
  await assert.rejects(authPopup(callback, req, config), { status: 400 });
  callback.searchParams.set("state", state);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    // Node supports redirect: "error", but the deployed workerd version does not.
    assert.equal(init.redirect, "manual");
    new Request(url, init);
    if (url.includes("access_token")) {
      assert.equal(init.body.get("code_verifier"), verifier);
      return Response.json({ access_token: "private-value" });
    }
    assert.equal(init.headers.Authorization, "Bearer private-value");
    if (url === "https://api.github.com/user") return Response.json(user);
    assert.equal(url, "https://api.github.com" + ctx.root);
    return Response.json(privateRepo);
  });
  const res = await authPopup(callback, req, config);
  assert.equal(data.token, "private-value");
  assert.ok(!(await res.text()).includes(data.token));
  await assert.rejects(authPopup(callback, req, config), { status: 400 });
});

test("failed login identifies the chosen user and diagnoses app access without starting a session", async t => {
  let data, installations;
  const session = { put: async v => { data = v; }, get: async () => data };
  const config = { ...env, STORE: { getByName: () => session } };
  const login = new URL("https://archive.example/auth/login");
  const selected = { account: { login: "TEST" }, repository_selection: "selected" };
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/access_token")) return Response.json({ access_token: "private-value" });
    if (url.endsWith("/user")) return Response.json(user);
    if (url.endsWith(ctx.root)) return new Response(null, { status: 404 });
    assert.equal(url, "https://api.github.com/user/installations?per_page=100");
    if (!installations) return new Response(null, { status: 403 });
    return Response.json({ installations, total_count: installations.length });
  });
  for (const [rows, expected] of [
    [[], /看不到 test 的应用安装/],
    [[selected], /勾选 Debug-Archive/],
    [[{ ...selected, suspended_at: "2026-01-01" }], /恢复/],
    [null, /都有仓库访问权限/],
  ]) {
    installations = rows;
    const start = await authPopup(login, new Request(login), config);
    const cookie = start.headers.get("set-cookie").split(";")[0];
    const callback = new URL("/auth/callback?code=test&state=" + cookie.split(".")[1], login);
    await authPopup(callback, new Request(callback, { headers: { cookie } }), config);
    assert.deepEqual(Object.keys(data), ["error"]);
    assert.match(data.error, /@alice/);
    assert.match(data.error, expected);
    assert.doesNotMatch(data.error, /private-value/);
  }
});

test("create with user token, close completed, allow retry of partial success", async t => {
  const calls = [];
  let failClose = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer user-token");
    const body = JSON.parse(init.body);
    calls.push([init.method, url, body]);
    if (failClose && init.method === "PATCH") return new Response(null, { status: 403 });
    return Response.json({ ...existing, ...body });
  });
  const item = await issues(ctx, "POST", api(""), draft);
  assert.equal(item.solved, true);
  assert.equal(calls[0][0], "POST");
  assert.equal(calls[0][1], "https://api.github.com" + ctx.root + "/issues");
  assert.ok(calls[1][1].endsWith("/issues/1"));
  assert.equal(calls[1][2].state_reason, "completed");
  failClose = true;
  const partial = await issues(ctx, "POST", api(""), draft);
  assert.match(partial.warning, /已发布/);
  assert.equal(partial.solved, false);
});

test("forbid editing other users, stale updates, non-admin pins and PRs", async t => {
  let row = existing;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, "GET");
    return Response.json(row);
  });
  const other = { ...ctx, user: { id: 99 } };
  await assert.rejects(issues(other, "PATCH", api("/1"), draft), { status: 403 });
  await assert.rejects(issues(ctx, "PATCH", api("/1"), draft), { status: 409 });
  await assert.rejects(issues(ctx, "POST", api("/1/pin"), { pinned: true }), { status: 403 });
  row = { ...existing, pull_request: {} };
  await assert.rejects(issues(ctx, "GET", api("/1")), { status: 404 });
  await assert.rejects(issues(ctx, "GET", api("/1/comments")), { status: 404 });
});

test("only allow Issue endpoints and filter pull requests from pagination", async t => {
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(new URL(url).searchParams.get("page"), "2");
    return Response.json([existing, ...Array(99).fill({ pull_request: {} })]);
  });
  const list = await issues(ctx, "GET", api("?page=2"));
  assert.equal(list.items.length, 1);
  assert.equal(list.more, true);
  await assert.rejects(issues(ctx, "GET", api("?page=-3")), { status: 400 });
  await assert.rejects(issues(ctx, "GET", api("/1/labels")), { status: 404 });
});

const key = "a".repeat(43);
const file = "b".repeat(43);
const requests = [
  ["GET", "me"], ["GET", "issues"], ["GET", "issues/1"], ["GET", "issues/1/comments"],
  ["GET", "images/" + file], ["POST", "issues"], ["PATCH", "issues/1"],
  ["POST", "issues/1/comments"], ["POST", "images"], ["POST", "favorites"], ["POST", "issues/1/pin"],
];

function invoke(config, method, path, ticket = key) {
  const url = new URL("https://archive.example/api/" + path);
  const req = new Request(url, {
    method, headers: ticket ? { Authorization: "Bearer " + ticket } : {},
  });
  return requestApi(req, url, config);
}

function fixture() {
  let entry = { token: ctx.token };
  const names = [];
  const STORE = { getByName(name) {
    names.push(name);
    if (name === "private-login:test/Debug-Archive:" + key) return {
      get: async () => entry,
      clear: async () => { entry = null; },
    };
    if (name === "private-image:78:" + file) return {
      image: async () => ({ bytes: new Uint8Array([1, 2, 3]), type: "image/png" }),
    };
    return { get: async () => null };
  }};
  return { ...env, STORE, names };
}

test("all reads and writes, including images and deep links, reject missing or expired sessions", async t => {
  const config = fixture();
  const network = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected network request"));
  for (const [method, path] of requests) {
    for (const ticket of ["", "old", "z".repeat(43)]) {
      await assert.rejects(invoke(config, method, path, ticket), { status: 401 });
    }
  }
  assert.equal(network.mock.callCount(), 0);
  assert.ok(config.names.every(n => n.startsWith("private-login:")));
});

test("a valid session cannot bypass revoked repository access or changed visibility", async t => {
  let mode;
  const config = fixture();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer user-token");
    assert.equal(init.cache, "no-store");
    if (url === "https://api.github.com/user") return Response.json(user);
    assert.ok(url.endsWith(ctx.root));
    if (mode === "removed") return new Response(null, { status: 404 });
    if (mode === "denied") return Response.json({ ...privateRepo, permissions: { pull: false } });
    return Response.json({ ...privateRepo, visibility: "public", private: false });
  });
  for (mode of ["denied", "removed", "public"]) {
    for (const [method, path] of requests) {
      await assert.rejects(invoke(config, method, path), { status: 403 });
    }
  }
  assert.ok(config.names.every(n => n.startsWith("private-login:")));
});

test("private issues and images recheck repository access on every read and reject logged-out users", async t => {
  const config = fixture();
  let repoChecks = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer user-token");
    const path = new URL(url).pathname;
    if (path === "/user") return Response.json(user);
    if (path === ctx.root) {
      repoChecks++;
      return Response.json(privateRepo);
    }
    assert.ok(path.startsWith(ctx.root + "/issues"));
    if (path.endsWith("/comments")) return Response.json([{ id: 9, user, body: "内部评论" }]);
    if (path.endsWith("/1")) return Response.json(existing);
    return Response.json([existing, { pull_request: {} }]);
  });
  const read = path => invoke(config, "GET", path);
  assert.equal((await read("issues")).items.length, 1);
  assert.equal((await read("issues/1")).author, user.login);
  assert.equal((await read("issues/1/comments")).items[0].body, "内部评论");
  const image = await read("images/" + file);
  assert.equal(image.headers.get("Content-Type"), "image/png");
  assert.equal((await image.arrayBuffer()).byteLength, 3);
  assert.equal(repoChecks, 4);
  await invoke(config, "POST", "logout");
  await assert.rejects(read("issues"), { status: 401 });
  await assert.rejects(read("images/" + file), { status: 401 });
  assert.equal(repoChecks, 4);
});

test("removing repository access blocks an already signed-in reader on the next request", async t => {
  const config = fixture();
  let allowed = true;
  t.mock.method(globalThis, "fetch", async url => {
    if (url === "https://api.github.com/user") return Response.json(user);
    assert.equal(url, "https://api.github.com" + ctx.root);
    return allowed ? Response.json(privateRepo) : new Response(null, { status: 404 });
  });
  assert.equal((await invoke(config, "GET", "me")).id, user.id);
  allowed = false;
  await assert.rejects(invoke(config, "GET", "images/" + file), { status: 403 });
  await assert.rejects(invoke(config, "POST", "issues"), { status: 403 });
});
