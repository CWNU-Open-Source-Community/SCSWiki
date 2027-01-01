# SCSWiki Assistant API

SCSWiki 智能助手后端只暴露站点需要的公开 API。浏览器不应直接访问 DeepSeek 或 DashScope，也不应拿到任何模型 API Key。

## 模型服务

默认使用云端模型：

```text
Chat       DeepSeek deepseek-v4-flash
Embedding  DashScope text-embedding-v4, 1024 dimensions
API        127.0.0.1:8787
Public     https://api.scswiki.com
```

常用环境变量：

```text
SCS_ASSISTANT_CHAT_URL=https://api.deepseek.com/chat/completions
SCS_ASSISTANT_CHAT_MODEL=deepseek-v4-flash
SCS_ASSISTANT_CHAT_API_KEY=...
SCS_ASSISTANT_EMBEDDING_URL=https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings
SCS_ASSISTANT_EMBEDDING_MODEL=text-embedding-v4
SCS_ASSISTANT_EMBEDDING_API_KEY=...
SCS_ASSISTANT_EMBEDDING_DIMENSIONS=1024
SCS_ASSISTANT_EMBEDDING_BATCH_SIZE=10
SCS_ASSISTANT_EMBEDDING_TIMEOUT_MS=30000
SCS_ASSISTANT_EMBEDDING_RETRIES=1
SCS_ASSISTANT_STREAM_IDLE_TIMEOUT_MS=30000
SCS_ASSISTANT_INDEX_EMBEDDING_TIMEOUT_MS=120000
SCS_ASSISTANT_INDEX_EMBEDDING_RETRIES=3
SCS_ASSISTANT_INDEX_PATH=assistant-data/scswiki-rag-index.json
SCS_ASSISTANT_PORT=8787
SCS_ASSISTANT_ALLOWED_ORIGINS=https://scswiki.com,https://www.scswiki.com,http://localhost:5173
SCS_ASSISTANT_RATE_LIMIT_WINDOW_MS=60000
SCS_ASSISTANT_RATE_LIMIT_MAX=10
ASSISTANT_DAILY_CAP=5000
```

其中全局每日问答上限优先读取 `ASSISTANT_DAILY_CAP`（同时兼容 `SCS_ASSISTANT_DAILY_CAP`，默认 `5000`）。

## 生成索引

旧的 `bge-m3` 索引不能和 `text-embedding-v4` 混用。Markdown 或结构化资料更新后，在云服务器上加载环境变量并重新生成索引：

索引收录与状态策略如下：

- `status: active` 的页面会索引清洗后的完整正文分块（`docs/materials/*.md` 课程资料详情页会自动剔除“维护方式”“上传前检查”等面向贡献者的样板小节）；同时自动纳入 `docs/.vitepress/materials.ts` 的全部课程资料清单与 `docs/.vitepress/data/electives-*.json` 的通识教育选修课数据。
- `status: needs-review` 的页面仅作为安全“发现条目（Discovery Entry）”进入索引，只记录页面标题、简介、所属栏目、页面链接与 `needs-review` 状态，不索引未核验正文的事实细节；后端加载索引时同样保留 `active` 与 `needs-review` 分块，命中后自动附带“待核验”可信度提醒。
- `draft` 和 `archived` 页面不进入检索索引，后端加载索引时也会过滤这两种状态。

```bash
set -a
. /etc/scswiki-assistant.env
set +a
pnpm assistant:index
```

索引默认通过同目录临时文件原子替换写入：

```text
assistant-data/scswiki-rag-index.json
```

构建时会记录当前仓库的 `gitCommit`。API 支持热重载索引文件：启动时如果索引的 `embeddingModel` 或 `embeddingDimensions` 与当前环境变量不一致，`/health` 会显示错误且聊天接口返回 503；若运行中已加载可用旧索引而热重载遇到损坏文件或配置不匹配，服务会保留旧索引继续提供服务，并在 `/health` 的 `index.lastReloadError` 中记录告警。

如果生成索引时出现 `AbortError: This operation was aborted`，通常是 embedding 请求超时，不是内容被敏感词拦截。可以先降低批量并延长索引超时：

```bash
export SCS_ASSISTANT_EMBEDDING_BATCH_SIZE=1
export SCS_ASSISTANT_INDEX_EMBEDDING_TIMEOUT_MS=180000
export SCS_ASSISTANT_INDEX_EMBEDDING_RETRIES=5
pnpm assistant:index
```

如果是平台内容审核或鉴权问题，通常会返回 4xx 状态码和错误正文，而不是 `AbortError`。

## 本地启动

本地调试需要提供真实 API Key：

```bash
cp .env.example .env.local
pnpm assistant:index
pnpm assistant:api
```

站点前端通过 `VITE_SCS_ASSISTANT_API_BASE` 连接后端。本地默认可设为：

```text
VITE_SCS_ASSISTANT_API_BASE=http://127.0.0.1:8787
```

## 云服务器部署

以下示例适用于 Ubuntu/Debian。服务器需要 Node.js 24+、pnpm、PM2 和 Caddy；启用投稿、审核与机器人还需要 PostgreSQL 15+，建议同时部署 Redis。

```bash
corepack enable
corepack prepare pnpm@9.15.4 --activate
npm install -g pm2
pnpm install --frozen-lockfile
```

创建 `/etc/scswiki-assistant.env`，权限建议设为 `600`：

```bash
sudo install -m 600 /dev/null /etc/scswiki-assistant.env
sudoedit /etc/scswiki-assistant.env
```

写入 `.env.example` 中除 `VITE_` 外的后端变量，并替换两个 API Key。

生成索引并启动 PM2：

```bash
set -a
. /etc/scswiki-assistant.env
set +a
pnpm assistant:index
pm2 start ecosystem.config.cjs --update-env
pm2 save
pm2 startup
```

将 `deploy/Caddyfile` 中的站点块合并到服务器的 Caddy 配置，或复制为 `/etc/caddy/Caddyfile` 后重载：

```bash
sudo caddy fmt --overwrite /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

验收：

```bash
pm2 status
curl https://api.scswiki.com/health
```

公网只需要开放 80/443。`8787` 只监听 `127.0.0.1`，由 Caddy 反代。

## 更新部署

以后在云服务器拉取新代码后，直接运行：

```bash
cd /srv/SCSWiki
git pull
bash deploy/update-assistant.sh
```

这个脚本会安装依赖、加载 `/etc/scswiki-assistant.env`、重建 `text-embedding-v4` 索引、重启 PM2，并校验本机 `/health`。

如果只是改了后端代码，不想重建索引和消耗 embedding API，可以运行：

```bash
bash deploy/update-assistant.sh --skip-index
```

如果服务器已经确认依赖没变，也可以跳过安装：

```bash
bash deploy/update-assistant.sh --skip-install
```

若数据库已应用前向兼容的新迁移而需要将后端代码回滚至旧版本，旧版 `migrate()` 检测到未知迁移记录会拒绝启动，此时应跳过迁移直接重启：

```bash
bash deploy/update-assistant.sh --skip-migrate
```

## QQ 官方机器人群推送

运行 `0004_bot_proactive_digest.sql` 迁移后重启 API 和 `scswiki-worker`。配置 `SCS_CONTENT_REPO_DIR` 为包含完整历史的独立内容仓库，确保运行用户可以非交互拉取 `origin/main`。早报仅抓取远端引用，不切换工作分支。本地无远端时读取 `HEAD`。

- 新群默认关闭。审核员与管理员可通过 `GET /api/v1/admin/bot/groups` 分页查看群组，使用 `PATCH /api/v1/admin/bot/groups/:id` 修改 `displayName`、`proactiveEnabled`（每日早报与手动广播开关）和 `submissionNotifyEnabled`（投稿审核状态群播报开关）。管理员还可通过 `PATCH /api/v1/admin/bot-groups/:id` 为任意机器人群组设置 `reviewNotifyEnabled`（维护者待审提醒群开关）。
- 仅管理员可以调用 `POST /api/v1/admin/bot/broadcast`。所有写操作需要网页登录会话、受信任的 Origin 和 `X-CSRF-Token`。CLI/MCP 令牌无法访问这些接口。
- 公告使用 `preset: "mobile_app_v1"` 或自定义 `title`、`items`、可选 `footerNote`。自定义公告必填 `idempotencyKey`，预设默认使用同名键。可传非空 `groupIds` 限定接收群，省略时面向全部已开启的活跃群。同一键只能对应同一内容，按群去重。启动和定时任务都不会发送首发公告。
- 首次启动只记录基线。此后北京时间每天 09:00 至 09:59 检查一次，已同步投稿、直接知识更新或手机版发布均可触发早报，无更新时静默。
- 早报对比上次检查与当前提交的 `docs/.vitepress/mobile-app-release.ts`。首次新增清单、`buildNumber` 增加，或构建号相同且 `version` 改变时，推送当前版本和前两条更新摘要。仅修改说明、格式或回退构建号不会触发推送。清单中的版本、构建号和更新说明请保留字面量写法。
- 通过 `bot_digest_state`、`bot_broadcasts`、`bot_broadcast_deliveries` 和 `audit_logs` 核对运行结果。手机版发布信息保存在 `bot_broadcasts.docs.appRelease`，不计入指南数量。若出现 `worker.digest_failed`，检查内容仓库、数据库权限及迁移版本。
- QQ 主动推送没有可供重试的回复序号。重启后仅在当天窗口内续发尚未领取的早报。投递中断且结果不明的群不会自动重发，人工核对前不要更换幂等键。

## 访问令牌与设备授权

后端为 `scswiki` 命令行工具与本地 stdio MCP 服务提供受限访问令牌（Scoped Access Tokens）和设备授权流程（Device Authorization Flow）：

- **受限访问令牌（Scoped PAT）**：仅从 `Authorization: Bearer <token>` 请求头读取（忽略查询参数、请求体与 Cookie）。权限范围由 Zod 与数据库 `CHECK` 约束固定为 `['contribute:read']` 或 `['contribute:read', 'contribute:write']`。令牌主体（`TokenPrincipal`）不含 `role` 与 `sessionId`，`GET /me/whoami` 不返回角色，且 `GET /submissions/:id`、`GET /attachments/:id` 对令牌强制仅限本人记录（owner-only，不继承审核员或管理员读取权限）。明文令牌仅在签发时返回一次（签发路由禁用幂等响应缓存），`personal_access_tokens` 仅持久化 SHA-256 `token_hash` 与 12 位展示前缀 `token_prefix`。每用户最多同时持有 10 个有效令牌（含已批准待领取的设备请求）；修改密码、角色变更、账号封禁、账号合并（源账号）与注销会撤销全部有效令牌并拒绝待领取的批准请求，而“退出其他会话”不影响令牌。投稿渠道字段 `submissions.submitted_via` 按 `web < cli < mcp` 单调递增（编辑与提交取 `greatest`，撤回保持不变），并在投稿与附件的 `audit_logs.after` 中记录 `{ via }` 或 `{ via, tokenId }`。
- **设备授权流程**：终端匿名调用 `POST /auth/device/start` 获取 10 分钟有效的设备码（存 SHA-256）与 8 位用户码（存 `otpPepper` HMAC），再调用 `POST /auth/device/poll` 轮询（过早轮询返回 `slow_down` 并按 5 秒步进退避至最多 60 秒）。用户在已登录浏览器通过 `POST /auth/device/inspect` 核对客户端自报信息、同网段提示与请求权限；`POST /auth/device/authorize`（仅允许保持或缩减请求权限）与手动创建 `POST /me/tokens` 均强制校验有效会话、Origin、CSRF 及 10 分钟内的 Step-up 二次认证。批准后首次轮询在单事务内加锁核验用户仍为 `active`、将请求置为 `consumed` 并一次性签发 90 天有效期的 `device` 令牌，重复轮询返回 `expired`。
- **`TOKEN_ROUTES` 默认拒绝与清空 Cookie 不变量**：`registerTokenGate` 在根 Fastify 实例上于 `@fastify/cookie`、`@fastify/cors` 之后、所有业务模块之前注册 `onRequest` 钩子。凡请求携带任何 `Authorization` 头，钩子首先执行 `req.cookies = Object.create(null)` 清空解析后的 Cookie（杜绝 Bearer 与浏览器会话混用，无效令牌也绝不回退至 Cookie），随后按路由器匹配的 `req.method + ' ' + req.routeOptions.url` 精确查表 `TOKEN_ROUTES`。未列入白名单的路由（含全部 `/admin/**`、令牌管理、设备审批、其余认证接口、自动 `HEAD` 路由与未知路径）在进入处理器前一律返回 `403 token_scope_forbidden`；会话守卫 `guard()` 对 `req.bearer` 亦做二次拒绝，且 CORS `allowedHeaders` 不放行跨站 `authorization` 头。
- **`personal_access_tokens` 列级更新最小权限**：迁移 `0003_cli_tokens.sql` 显式执行 `REVOKE UPDATE ON "personal_access_tokens" FROM scs_app`，仅授予 `GRANT UPDATE ("last_used_at", "revoked_at", "revoked_reason") ON "personal_access_tokens" TO scs_app`。运行期应用角色无法篡改既有令牌的 `user_id`、`scopes`、`token_hash` 或 `expires_at`。生产库执行迁移后可在 `psql` 中运行 `\dp personal_access_tokens` 核验列级权限。

## 附件云查杀（VirusTotal API v3 / ClamAV）与 AI 智能预审清单

运行 `0005_av_and_ai_prereview.sql` 迁移后重启 API 和 `scswiki-worker`，审核台提供三层投稿防线的后两层能力：

- **第 2 层病毒扫描引擎（`SCS_AV_ENGINE=auto|virustotal|clamav|none`）**：
  - `auto`（默认）：优先使用已配置 `SCS_VIRUSTOTAL_API_KEY` 的 VirusTotal API v3 云查杀（零本机病毒库内存占用）；未配置时回退至已配置的 `SCS_CLAMAV_HOST`；两者均未配置时保持 `not_configured`。
  - VirusTotal 流程先以附件 SHA-256 秒查 `GET /api/v3/files/{sha256}`，未命中（404）时对 `<= 32 MiB` 文件流式上传至 `POST /api/v3/files`，对 `> 32 MiB` 大文件先调 `GET /api/v3/files/upload_url` 再流式上传，并按指数退避轮询 `GET /api/v3/analyses/{id}`。
  - `malicious > 0` 直接隔离驳回并删除桶内对象（`reject_code = malware`）；`suspicious > 0` 标记可疑提醒重点复核；遭遇 HTTP 429 限流或超过 `SCS_AV_SCAN_TIMEOUT_MS`（默认 `60000`）时，在 `SCS_AV_FAIL_OPEN=true`（默认）下记录 `rate_limited` / `scan_timeout` / `scan_error` 降级状态进入待审队列，维护者可在审核台点击「重试扫描」（`POST /api/v1/admin/attachments/:id/rescan`）。
- **第 3 层 AI 智能预审清单（`SCS_AI_PREREVIEW_ENABLED=true|false`，默认 `false`）**：
  - 默认复用聊天模型配置，也可通过 `SCS_AI_PREREVIEW_BASE_URL`、`SCS_AI_PREREVIEW_MODEL`、`SCS_AI_PREREVIEW_API_KEY`、`SCS_AI_PREREVIEW_MAX_IMAGES`（默认 `6`）、`SCS_AI_PREREVIEW_TIMEOUT_MS`（默认 `45000`）单独指向 Gemini OpenAI 兼容端点（如 `gemini-3.5-flash-lite`，默认自动启用 `reasoning_effort=minimal` 控延迟与成本）。
  - 先在本地只读收集确定性静态预检线索（ZIP 页面数核对、HTML/Markdown 内部相对死链、外链域名、非 `.example` 邮箱、敏感号码模式、图片 EXIF/GPS 与限量抽检图片），再附带严格反提示词注入边界交由模型输出结构化只读核查清单。
  - 全程通过 `outbox_jobs`（`submission.ai_prereview`）异步执行，首次提交与退回重提新版本自动入队，绝不阻塞投稿入审；维护者可在审核台通过 `POST /api/v1/admin/submissions/:id/ai-prereview` 手动重新预审（带 15 秒冷却与并发去重）。

## 投稿审核状态 QQ 自动同步与维护者群待审提醒

运行 `0006_qq_status_sync.sql` 迁移后重启 API 和 `scswiki-worker`，可启用用户侧审核结果分级同步与维护者群新单/重交提醒（支持 OneBot v11 / NapCat HTTP 网关及 QQ 官方机器人主动推送）：

- **环境变量配置**：
  - `SCS_ONEBOT_HTTP_URL`：OneBot v11 / NapCat HTTP 服务地址（如 `http://127.0.0.1:3000`），可选配置 `SCS_ONEBOT_ACCESS_TOKEN` 与 `SCS_ONEBOT_TIMEOUT_MS`（默认 `8000`）。
  - `SCS_BOT_SUBMISSION_NOTIFY_ENABLED`：用户侧投稿审核状态 QQ 同步总开关（默认 `true`）。
  - `SCS_BOT_SUBMISSION_GROUP_IDS`：接收公开过审喜报与退回轻量提醒的 OneBot QQ 群号列表（逗号分隔；也会自动合并 `bot_groups.submission_notify_enabled = true` 的活跃群并按群号去重）。
  - `SCS_BOT_REVIEW_GROUP_ID`：接收新投稿待审与退回重交提醒的维护者审核群号（支持单个或逗号分隔多个 QQ 群号；未配置且无 `review_notify_enabled = true` 群时静默跳过）。
- **用户侧分级隐私红线（`outbox_jobs` 主题 `bot.submission_status`）**：
  - **审核通过（`approved`）**：向开启播报的交流群发送喜报；仅当投稿为公开署名（`credit_mode = 'public'`）、用户公开主页开启且开启群内 `@提醒`（`users.qq_group_notify_enabled = true`，可在 `/account/qq` 随时切换）并已绑定 QQ 号时，使用 OneBot v11 标准消息段数组 `{ type: 'at', data: { qq } }` 点名祝贺；匿名投稿或关闭群内提醒时仅发送无署名上线简报，绝不暴露 QQ 号或昵称。
  - **退回修改（`changes_requested`）**：仅对公开署名、已绑定 QQ 且开启群内提醒的投稿人发送轻量 `@本人` 引导（前往 `/account/contributions` 查看），**数据库查询层与消息层严格隔离 `noteToAuthor`，绝不在群公屏泄露具体退回原因**。
  - **直接驳回（`rejected`）**：**严禁发送到任何公开 QQ 群**；若配置了 OneBot 网关且用户已绑定 QQ 号，仅尝试调用 `send_private_msg` 发送中性引导通知，非好友或私聊失败时静默回退至站内通知，不重试死循环、不降级到公开群。
- **维护者群待审提醒（`outbox_jobs` 主题 `bot.review_alert`）**：
  - 首次提交（`revisionNo = 1`，「新投稿待审」）与退回修改后重新提交（`revisionNo >= 2`，「退回重交（第 N 版）待审」）自动异步入队，包含工单编号、标题、类型、投稿人昵称、附件数量与直达审核链接 `/review/item?id=<id>`，不拼接正文、备注或原始未转义 CQ 码。
  - 所有投递通过 `bot_submission_deliveries` 按 `(dedupe_key, target_key)` 持久化幂等去重，防止部分群重试时重复刷屏。
