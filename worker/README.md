# 调试问题汇总部署指南

公开的 [Wiki](https://github.com/ZJU-HelloWorld/Wiki) 只保存栏目入口和应用代码。调试记录、解决方法和评论保存在 [ZJU-HelloWorld/Debug-Archive](https://github.com/ZJU-HelloWorld/Debug-Archive) 的私有 Issues 中。个人收藏、会话和图片由 Cloudflare Durable Objects 保存。未配置 `DEBUG_ARCHIVE_URL` 时只显示尚未连接的提示。

## 1. 检查私有仓库权限

`ZJU-HelloWorld/Debug-Archive` 已开启 Issues。保持仓库可见性为 **Private**。用户须拥有该仓库的 Read 或更高权限。只加入组织不会自动获得本站访问权，实际以 GitHub 仓库授权为准。

- 拥有仓库读取权限的外部协作者也能登录。成员离队时请核对组织基础权限、团队授权和个人授权，确保已撤销仓库访问权。撤权后下一次请求将被拒绝，已下载的副本无法收回。
- 每次读取或写入前，Worker 用同一个 GitHub App 用户令牌请求 [当前账号](https://docs.github.com/en/rest/users/users#get-the-authenticated-user) 和 [目标仓库](https://docs.github.com/en/rest/repos/repos#get-a-repository)，核对 `permissions.pull`、私有可见性和 Issues 开关。无需读取组织成员列表。普通成员可编辑自己的问题，仓库管理员可编辑其他问题及置顶。建议在私有仓库创建 `精华` 标签。
- 该仓库专用于调试记录。直接在私有仓库中创建的 Issue 和评论也会显示，PR 不显示。公开 Wiki 的 Issues 不会被导入。若曾向公开仓库提交敏感信息，仅切换配置无法撤回已有的公开内容。

## 2. 部署 Worker

使用 Node.js 22.19+ 或 24。在 Windows PowerShell 中，从 Wiki 根目录运行以下命令。若当前已经在 `worker` 目录，跳过第一行。

```powershell
Set-Location worker
# 已安装 Node.js，但 PowerShell 找不到 npm 时，在当前终端补充默认安装路径
if (!(Get-Command npm.cmd -ErrorAction SilentlyContinue) -and (Test-Path "$env:ProgramFiles\nodejs\npm.cmd")) {
    $env:Path = "$env:ProgramFiles\nodejs;$env:Path"
}
npm.cmd ci
npm.cmd test
.\node_modules\.bin\wrangler.cmd login
.\node_modules\.bin\wrangler.cmd whoami
npm.cmd run deploy
```

首次部署时，Wrangler 会自动注册 workers.dev 子域名或提示你指定名称。本项目当前的 Worker 地址为 `https://helloworld-debug-archive.helloworld-debug-archive.workers.dev`。若更换部署账号，请以终端输出的 HTTPS 根地址为准。此时还需要配置 GitHub App。静态资源与 SQLite Durable Objects 绑定由 `wrangler.toml` 一起部署，无需创建 D1、KV 或 R2。

若使用其他组织、仓库或 Wiki 域名，请先修改 `wrangler.toml` 的 `ORG`、`REPO` 和 `WIKI_ORIGIN`。`WIKI_ORIGIN` 仅含协议、域名和可选端口，例如 `https://zju-helloworld.github.io`，不能包含 `/Wiki/`。登录提示中的仓库全名在 `worker/client/app.js`。

## 3. 配置 GitHub App

请用个人 GitHub 账号[打开预填的 GitHub App 注册页](https://github.com/settings/apps/new?name=ZJU-HelloWorld-Debug-Wiki&url=https%3A%2F%2Fzju-helloworld.github.io%2FWiki%2F&callback_urls%5B%5D=https%3A%2F%2Fhelloworld-debug-archive.helloworld-debug-archive.workers.dev%2Fauth%2Fcallback&public=true&webhook_active=false&issues=write)，核对以下设置。若应用已经注册，直接检查原有应用的设置即可。

| 设置 | 取值 |
| --- | --- |
| Homepage URL | `https://zju-helloworld.github.io/Wiki/` |
| Callback URL | `https://helloworld-debug-archive.helloworld-debug-archive.workers.dev/auth/callback` |
| Webhook | 关闭 |
| Repository permissions | Issues 读写，Metadata 只读 |
| Organization permissions | 全部选择 No access，包括 Members |
| Repository administration | No access |
| Where can this GitHub App be installed? | Any account |

选择 Any account 让个人账号注册的应用可以安装到组织。应用安装范围和私有仓库的可见性相互独立。在应用的 **Install App** 页面选择 `ZJU-HelloWorld` → **Only select repositories** → `Debug-Archive`，无需授权公开 Wiki 或其他仓库。若只能点击 Request，组织可能限制仓库管理员安装应用，请按 [GitHub 安装规则](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party#who-can-install-a-github-app) 提交审批。

完成安装后，复制应用的 **Client ID**，生成 **Client secret**。在 `worker` 目录依次运行以下命令，按交互提示分别粘贴，避免把密钥写入命令历史。无需生成安装私钥。

```powershell
.\node_modules\.bin\wrangler.cmd secret put CLIENT_ID
.\node_modules\.bin\wrangler.cmd secret put CLIENT_SECRET
```

登录使用 [GitHub App 用户授权](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) 和 PKCE。GitHub 令牌只存放在 Worker 的会话对象中，最长 8 小时，浏览器内只保留随机会话标识。成员应允许登录弹窗，用完点击退出。

每次登录都会通过 `prompt=select_account` 请求 GitHub 显示账号选择器。若授权后仍无法读取仓库，请用提示中的 GitHub 账号直接打开[私有仓库](https://github.com/ZJU-HelloWorld/Debug-Archive)。如果能打开，请管理员在[应用安装页](https://github.com/apps/zju-helloworld-debug-wiki/installations/new)检查组织安装、暂停状态和仓库范围。只安装到个人账号无法访问组织的私有仓库。

登录时若仓库请求返回 404，Worker 会用同一个用户令牌查询[该账号可见的应用安装](https://docs.github.com/en/rest/apps/installations#list-app-installations-accessible-to-the-user-access-token)。看不到组织安装也可能是当前账号权限不足。查询结果仅用于提示，不会授予访问权限。

## 4. 接入 Wiki

在 `ZJU-HelloWorld/Wiki` 仓库的 Settings → Secrets and variables → Actions → Variables 中新增 **Repository variable** `DEBUG_ARCHIVE_URL`，值为 Worker 的 HTTPS 根地址，不带 `/auth/callback`。这里仅存放公开网址。

让包含本次改动的 `main` 或 `master` 分支运行 `Deploy to Github Pages`。只修改仓库变量不会触发构建，需要重新运行工作流。以后修改 `worker/` 后需单独运行 `npm run deploy`。Wiki 的原部署流程仅构建文档。

## 5. 上线验收

1. 无痕窗口打开栏目和带 `#issue-1` 的分享链接，均只能看到登录入口。未登录直接请求列表、详情、评论和图片 API 应返回 HTTP 401。未获授权的账号无法直接浏览私有仓库。
2. 用已获授权的普通成员登录，发布一条不含敏感信息的测试记录。检查私有仓库中的署名，确认公开 Wiki 仓库无新增 Issue。
3. 用另一位成员打开分享链接，确认能查看图片、评论但不能编辑他人问题。作者补充解决方案、更新状态后，确认列表和搜索结果已更新。
4. 退出后使用浏览器后退或重新打开链接，确认正文、截图和评论不再显示。确认没有仓库读取权限的用户被拒绝，即使该用户属于组织。
5. 确认 MkDocs 的静态页面和 `search/search_index.json` 中没有测试正文。切勿将私有问题快照、附件和应用密钥提交到 Wiki 仓库。
6. 登录后切换到其他 Wiki 页面并返回，确认重新验证权限后可以读取列表。模拟 Worker 连接中断，确认嵌入页在 12 秒后自动重试一次，可手动重新连接或打开私有 Issues。若仅会话查询超时，恢复网络后点击「重新连接」应能继续使用有效会话。请勿自动重发写入请求。

## 本地验证

```powershell
# 在 worker 目录，使用独立的测试应用、私有测试仓库和 .dev.vars
npm.cmd ci
npm.cmd test
.\node_modules\.bin\wrangler.cmd deploy --dry-run
npm.cmd run dev -- --var WIKI_ORIGIN:http://127.0.0.1:8000 --var REPO:Debug-Archive-Test

# 另一个终端，在 Wiki 根目录
$env:DEBUG_ARCHIVE_URL = 'http://127.0.0.1:8787'
mkdocs serve -a 127.0.0.1:8000
```

测试应用的回调为 `http://127.0.0.1:8787/auth/callback`。`worker/.dev.vars` 使用两行 `CLIENT_ID=...` 和 `CLIENT_SECRET=...`，该文件已在 `.gitignore` 排除。若不设置 `DEBUG_ARCHIVE_URL`，可单独运行 `mkdocs build` 验证未接入时的页面。

## 维护与边界

- 站内搜索按每批 100 条读取私有 Issues，在成员浏览器内按标题、正文、标签、作者或编号搜索。评论不参与搜索。分类列表在 `src/shared.js`，分类和标签随正文保存。管理员经 Wiki 保存时还会同步 GitHub 标签。
- 浏览器可缓存不包含用户数据的静态页面、脚本和样式（`/`、`/app.js`、`/app.css`）5 分钟。授权、会话、问题、评论、图片和错误响应均使用 `private, no-store`。GitHub 用户令牌只保留在后端。私有会话和附件使用独立的存储前缀，旧公开版本的会话和图片链接不能用于此版本。已下载或导出的副本仍需自行妥善保管。
- 图片通过登录后验证权限的接口加载。支持 PNG 和 JPEG，每张最多 2 MB。上传立即保存，取消编辑或删除 GitHub Issue 不会自动清理附件。导出的 Markdown 含附件引用，不含图片文件。迁移时应保留原私有仓库及 Durable Objects 数据，图片和收藏与仓库 ID 绑定。
- 如需下线，停用 Worker 并撤销 GitHub App 安装。移除 Wiki 地址只能隐藏入口。GitHub 仓库访问权限独立管理。
