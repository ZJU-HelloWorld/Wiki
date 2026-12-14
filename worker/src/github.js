import { categories, sections, formatBody, parseBody } from "./shared.js";

export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function check(ok, status = 400, message = "请检查提交的内容。") {
  if (!ok) throw new Problem(status, message);
}

export async function github(token, path, method = "GET", data) {
  check(token, 401, "请登录后访问。");
  const res = await fetch("https://api.github.com" + path, {
    // This Workers compatibility date only supports manual/follow. Never follow
    // redirects on requests carrying credentials.
    method, redirect: "manual", cache: "no-store",
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "HelloWorld-Wiki-Archive",
    },
    body: data && JSON.stringify(data),
  });
  check(res.status < 300 || res.status >= 400, 502, "GitHub API 返回重定向，请检查仓库地址。");
  if (!res.ok) {
    const limited = res.status === 429 || res.headers.get("x-ratelimit-remaining") === "0";
    if (limited) throw new Problem(429, "GitHub 请求过于频繁，请稍后重试。");
    const messages = {
      401: "GitHub 授权已过期，请重新登录。",
      403: "GitHub 拒绝访问，请检查应用权限和仓库权限。",
      404: "问题不存在或你无权访问该私有仓库。",
      410: "请先在私有问题库中启用 Issues。",
      422: "GitHub 未接受提交，请检查内容和长度。",
    };
    throw new Problem(res.status, messages[res.status] || "GitHub 服务暂时不可用。");
  }
  return res.status === 204 ? null : res.json();
}

// A private repo can return 404 for either missing user access or missing app
// access. Installation visibility is a diagnostic only, never a grant of access.
async function loginHint(env, token) {
  const result = await github(token, "/user/installations?per_page=100").catch(() => null);
  const installs = result?.installations;
  const org = installs?.find(i => i.account?.login?.toLowerCase() === env.ORG.toLowerCase());
  if (org?.suspended_at) return `请管理员恢复 ${env.ORG} 的 GitHub App 安装。`;
  if (org?.repository_selection === "selected") {
    return `请确认账号能打开仓库，并请管理员检查 ${env.ORG} 的 GitHub App 是否已勾选 ${env.REPO}。`;
  }
  if (!org && installs && result.total_count === installs.length) {
    return `当前账号看不到 ${env.ORG} 的应用安装。如果能直接打开仓库，请管理员确认 GitHub App 已安装到该组织并获准访问 ${env.REPO}。`;
  }
  return "请确认该账号和 GitHub App 都有仓库访问权限。";
}

export async function authorize(env, token, { diagnoseLogin = false } = {}) {
  // Use the same user access token for identity and effective repository permissions.
  const user = await github(token, "/user");
  check(Number.isSafeInteger(user?.id) && user.id > 0 && typeof user.login === "string" &&
    user.login.trim(), 403, "无法确认 GitHub 账号身份。");
  const root = "/repos/" + env.ORG + "/" + env.REPO;
  let repo;
  try {
    repo = await github(token, root);
  } catch (error) {
    if (error.status !== 404 && error.status !== 403) throw error;
    const hint = diagnoseLogin && error.status === 404
      ? await loginHint(env, token) : "请确认该账号和 GitHub App 都有仓库访问权限。";
    throw new Problem(403, `已选择 @${user.login}，但应用无法读取 ${env.ORG}/${env.REPO}。${hint}`);
  }
  // Fail closed if the repository is made public or switched to enterprise-wide access.
  check(Number.isSafeInteger(repo?.id) && repo.id > 0 && repo.visibility === "private" &&
    repo.private === true && repo.has_issues === true, 403, "问题库必须是已开启 Issues 的私有仓库。");
  check(repo.permissions?.pull === true, 403, `GitHub 未确认 @${user.login} 的仓库读取权限，请检查账号或重新选择。`);
  return {
    token, root, repoId: repo.id,
    user: { id: user.id, login: user.login, admin: repo.permissions.admin === true },
  };
}

function textField(value, min, max) {
  check(typeof value === "string" && value.trim().length >= min && value.length <= max);
  return value.trim();
}
export function validate(input) {
  check(input && categories.includes(input.category) && typeof input.solved === "boolean");
  check(Array.isArray(input.tags) && input.tags.length <= 6, 400, "最多添加 6 个标签。");
  const tags = [...new Set(input.tags.map(t => textField(t, 1, 24)))];
  check(tags.every(t => /^[\p{L}\p{N}_.+#/-]+$/u.test(t)), 400, "标签支持中英文、数字及 _ . + # / -，最长 24 个字符。");
  const record = { title: textField(input.title, 1, 180), category: input.category, tags };
  for (const field of Object.keys(sections)) {
    const required = field === "problem" || (field === "solution" && input.solved);
    record[field] = textField(input[field] ?? "", required ? 1 : 0, 60000);
    check(!record[field].includes("<!--hw:"), 400, "正文包含保留的分隔符。");
  }
  const body = formatBody(record);
  check(body.length <= 65000, 400, "正文过长，请精简日志。");
  return { title: record.title, body };
}

function issueView(row) {
  return {
    number: row.number, title: row.title, body: row.body || "",
    author: row.user?.login || "ghost", authorId: row.user?.id,
    updated: row.updated_at, created: row.created_at, comments: row.comments,
    solved: row.state === "closed" && row.state_reason !== "not_planned",
    pinned: row.labels?.some(l => l.name === "精华"),
  };
}

function commentView(row) {
  return { author: row.user?.login || "ghost", body: row.body || "", created: row.created_at };
}

export async function issues(ctx, method, url, input) {
  const { token, root, user } = ctx;
  check(token && user?.id, 401, "请使用有仓库读取权限的 GitHub 账号登录。");
  const match = /^\/api\/issues(?:\/([1-9]\d{0,8})(\/comments|\/pin)?)?$/.exec(url.pathname);
  check(match, 404, "找不到该接口。");
  const [, number, action] = match;
  const page = Number(url.searchParams.get("page") || 1);
  check(Number.isSafeInteger(page) && page > 0 && page < 10000);
  const list = root + "/issues";
  if (!number && method === "GET") {
    const rows = await github(token, list + "?state=all&sort=created&direction=desc&per_page=100&page=" + page);
    return { items: rows.filter(row => !row.pull_request).map(issueView), more: rows.length === 100 };
  }
  const path = list + "/" + number;
  let previous;
  if (number) {
    previous = await github(token, path);
    check(!previous.pull_request, 404, "找不到该问题。");
    if (action === "/comments") {
      if (method === "GET") {
        const rows = await github(token, path + action + "?per_page=100&page=" + page);
        return { items: rows.map(commentView), more: rows.length === 100 };
      }
      check(method === "POST", 405);
      const comment = await github(token, path + action, "POST", { body: textField(input.body, 1, 60000) });
      check(comment.user?.id === user.id && comment.id, 502, "无法核实评论作者。");
      return commentView(comment);
    }
    if (action === "/pin") {
      check(method === "POST" && user.admin, 403, "仅仓库管理员可以置顶。");
      if (input.pinned) await github(token, path + "/labels", "POST", { labels: ["精华"] });
      else await github(token, path + "/labels/" + encodeURIComponent("精华"), "DELETE");
      return { pinned: !!input.pinned };
    }
    if (method === "GET") return issueView(previous);
    check(method === "PATCH", 405);
    check(user.admin || previous.user?.id === user.id, 403, "只能编辑自己发布的问题。");
    check(input.updated === previous.updated_at, 409, "问题已被更新，请复制修改内容后刷新再编辑。");
  } else check(method === "POST", 405);

  const data = validate(input);
  const state = input.solved ? { state: "closed", state_reason: "completed" } : { state: "open" };
  let row;
  let warning = "";
  if (previous) {
    row = await github(token, path, "PATCH", { ...data, ...state });
  } else {
    row = await github(token, list, "POST", data);
    check(row.user?.id === user.id && row.id && row.number, 502, "无法核实问题作者。");
    if (input.solved) {
      try {
        row = await github(token, list + "/" + row.number, "PATCH", state);
      } catch {
        warning = "问题已发布，但未能关闭，请编辑后重新保存为已解决。";
      }
    }
  }
  // The body is authoritative. Read-only contributors cannot apply GitHub labels.
  if (user.admin) {
    const { category, tags } = parseBody(data.body);
    const keep = (row.labels || []).map(l => l.name).filter(n => !/^(分类|标签)：/.test(n));
    try {
      row = await github(token, list + "/" + row.number, "PATCH", {
        labels: [...keep, "分类：" + category, ...tags.map(t => "标签：" + t)],
      });
    } catch {
      warning += "分类已保存在正文中，GitHub 标签未同步。";
    }
  }
  return { ...issueView(row), warning };
}
