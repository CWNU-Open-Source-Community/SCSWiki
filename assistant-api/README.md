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
