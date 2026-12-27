# scswiki

SCSWiki（西华师范大学计算机学院学生知识库）官方投稿命令行工具与本地标准输入输出（stdio）MCP 服务。

- **零第三方运行时依赖**：单文件打包，离线即可运行，要求 Node.js `>= 20`。
- **双模式合一**：既可在终端用 `npx -y scswiki` 检索与投稿，也可作为本地 MCP 服务接入 Claude Code、Codex、Cursor、Windsurf、Trae、Antigravity、Cherry Studio 等客户端。
- **人工审核发布**：所有新增与修订稿件均须先通过隐私与许可确认，再进入人工审核队列，审核通过后才会公开。

## 快速开始

无需全局安装，直接通过 `npx` 运行：

```bash
# 1. 在浏览器完成设备授权登录
npx -y scswiki login

# 2. 搜索知识库词条、课程资料或竞赛活动（无需登录）
npx -y scswiki search 操作系统

# 3. 查看当前登录身份与贡献值
npx -y scswiki whoami
```

## 登录与凭据安全

### 设备流与标准输入登录

```bash
# 默认设备授权流（申请只读 + 投稿写入权限，自动打开浏览器，有效期 90 天）
npx -y scswiki login

# 仅申请只读权限（contribute:read）
npx -y scswiki login --read-only

# 不自动打开浏览器，仅在终端显示授权地址与 8 位设备代码
npx -y scswiki login --no-browser

# 无浏览器环境：在 https://scswiki.com/account/ 手动创建令牌后通过标准输入导入
printf '%s\n' "$MY_SCSWIKI_TOKEN" | npx -y scswiki login --token-stdin
```

- 令牌**绝不**通过命令行参数传入，防止泄露至 Shell 历史记录或系统进程列表。`--token-stdin` 会先调用 `GET /me/whoami` 校验令牌有效性，再写入本机凭据文件。
- 退出登录并撤销当前令牌：

```bash
npx -y scswiki logout
```

若退出时网络不可达，本机凭据仍会被清除，命令以退出码 `6` 结束并提示前往 `https://scswiki.com/account/` 手动撤销。

### 凭据文件与环境变量

- **凭据路径**：所有平台默认保存在 `~/.config/scswiki/credentials.json`（可通过 `SCSWIKI_CONFIG_DIR` 覆盖目录）。
- **权限校验**：凭据目录权限设为 `0700`，文件采用临时文件原子写入并设为 `0600`。在 macOS 与 Linux 上，读取时会校验文件归属当前用户且组与其他用户无任何权限（`mode & 0o077 === 0`）；若权限过宽（如 `0644`），命令拒绝读取并以退出码 `3` 提示执行 `chmod 600`。
- **按 Origin 隔离**：凭据按 API `Origin`（如 `https://api.scswiki.com`）分项索引。切换 `--api-url` 时不会把已保存的令牌发往其他服务器。`SCSWIKI_TOKEN` 不绑定 Origin，会发往当前指定的 API 地址，请不要与不信任的 `--api-url` 同时使用；向对象存储签名地址流式上传附件或调用 `/auth/device/*` 时也绝不携带令牌。
- **不读取工作区配置**：不从当前工作目录加载任何配置文件，防止克隆的仓库重定向 API 地址窃取令牌。

| 环境变量             | 说明                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| `SCSWIKI_TOKEN`      | 指定当前进程使用的访问令牌，优先于 `credentials.json`，且不会写入磁盘                                    |
| `SCSWIKI_API_URL`    | 覆盖默认 API 地址（默认 `https://api.scswiki.com`；除 `127.0.0.1`、`::1`、`localhost` 外必须使用 HTTPS） |
| `SCSWIKI_CONFIG_DIR` | 自定义凭据文件所在目录（默认 `~/.config/scswiki`）                                                       |

## 命令行用法

全局选项：`--json`（在标准输出打印单个 JSON 结果或 `{ "error": { "code", "message", "details", "requestId" } }`）、`--api-url <url>`、`--help`（`-h`）、`--version`（`-v`）。

| 命令                                                                                                  | 说明                                                                              |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `login [--read-only] [--no-browser] [--token-stdin]`                                                  | 设备授权登录，或从标准输入导入并校验令牌                                          |
| `logout`                                                                                              | 撤销当前令牌并删除本机对应凭据                                                    |
| `whoami`                                                                                              | 查看昵称、账号标识、贡献值、令牌名称、权限与到期时间                              |
| `courses [<courseKey>]`                                                                               | 列出可投稿课程与资料分类；传入 `courseKey` 时同时列出已有资料标题（无需登录）     |
| `search <query> [--kind page\|material\|event] [--limit n]`                                           | 按关键词或快捷编号（如 `#M-OS`）检索知识库，默认最多 8 条，上限 20 条（无需登录） |
| `read <path-or-code> [-o <file.md>] [--force]`                                                        | 读取页面 Markdown 正文；`-o` 同时生成版本伴随文件（无需登录）                     |
| `validate <type> --file <json> [--body-file <md>]`                                                    | 本地校验稿件结构、Markdown 安全规则、基线版本与写作提醒，不创建服务端记录         |
| `submit <type> --file <json> [--body-file <md>] [--attach <file>]... [--anonymous] [--draft] [--yes]` | 创建草稿、上传并等待附件安全扫描后提交审核；`--draft` 仅保存草稿                  |
| `submissions [--id <id>] [--status s] [--type t] [--limit n]`                                         | 查看本人投稿列表，或通过 `--id` 查看单条稿件详情、`lockVersion` 与审核意见        |
| `revise <id> [--file <json>] [--body-file <md>] [--attach <file>]... [--draft] [--yes]`               | 修改 `draft` 或 `changes_requested` 状态的投稿；`--file` 会整体替换原 `payload`   |
| `withdraw <id> [--yes]`                                                                               | 永久撤回未发布的投稿（撤回后不可恢复；仅提供命令行人工操作）                      |
| `mcp [--allow-dir <dir>]...`                                                                          | 启动本地 stdio MCP 服务                                                           |

投稿类型 `<type>` 支持：`course_material`（课程资料）、`event_entry`（竞赛与活动）、`page_revision`（页面修订）、`faq_guide`（问答与指南）、`quick_fix`（快速纠错）。

### 常用流程示例

#### 1. 修改现有页面（`read -o` 与 `.scswiki.json` 版本伴随文件）

```bash
# 读取页面正文并保存到本地文件
npx -y scswiki read /start/faq -o faq.md
```

使用 `-o faq.md` 时，工具会在同目录同时生成 `faq.md.scswiki.json`，记录 `{ "pagePath", "baseCommit", "baseSha256" }`。提交或校验页面修改时，CLI 会从该伴随文件读取基线版本，**不会**在提交时自动拉取最新版本顶替，以免覆盖他人刚合入但你尚未阅读的内容。请勿删除或手动修改 `.scswiki.json`；若覆盖已有文件需显式传入 `--force`。

编辑 `faq.md` 并准备 `revision.json`（包含 `summary`、`reason` 及必要的 `sourceUrls`）后：

```bash
# 本地校验
npx -y scswiki validate page_revision --file revision.json --body-file faq.md

# 提交人工审核（交互终端会依次确认隐私与 CC BY-SA 4.0 许可；已获确认时可加 --yes）
npx -y scswiki submit page_revision --file revision.json --body-file faq.md
```

`--body-file` 会自动填入对应类型的正文字段：`page_revision` 的 `proposedBody`、`event_entry` 的 `body`、`faq_guide` 的 `answer`（问答）或 `body`（指南）；JSON 文件中不要重复填写同一正文字段。

#### 2. 上传课程资料

```bash
# 先查看课程编号与可用资料分类
npx -y scswiki courses
npx -y scswiki courses computer-os

# 上传资料并提交（--attach 会追加到本地文件列表，也可在 JSON 的 files[].path 中指定）
npx -y scswiki submit course_material --file material.json --attach 操作系统复习笔记.pdf

# 仅保存草稿或匿名署名
npx -y scswiki submit course_material --file material.json --attach 复习提纲.pdf --anonymous --draft
```

单次课程资料投稿最多关联 5 个文件、总计 150 MiB（ZIP 单文件最大 100 MiB，PDF / DOCX / PPTX / XLSX 最大 50 MiB，PNG / JPG / WEBP 最大 10 MiB，MD / TXT 最大 2 MiB）。

#### 3. 查看审核进度、按意见修改与撤回

```bash
# 列出自己的投稿，或按状态筛选待修改稿件
npx -y scswiki submissions --status changes_requested

# 查看单条投稿的标题、状态、lockVersion 与审核员意见
npx -y scswiki submissions --id <投稿编号>

# 按审核意见更新稿件并重新提交
npx -y scswiki revise <投稿编号> --file material.json

# 永久撤回投稿
npx -y scswiki withdraw <投稿编号>
```

## 退出码

| 退出码 | 含义                                                                                  |
| ------ | ------------------------------------------------------------------------------------- |
| `0`    | 执行成功                                                                              |
| `1`    | 服务端内部错误（5xx）或响应无法解析                                                   |
| `2`    | 命令参数错误，或缺少交互确认（如非交互终端未传 `--yes`，草稿已保留）                  |
| `3`    | 未登录、凭据权限不安全、`token_invalid`、`account_suspended`，或设备授权被拒绝/已过期 |
| `4`    | 本地校验或服务端参数校验未通过（400、413、415），或上传附件未通过安全扫描             |
| `5`    | 状态或版本冲突、记录不存在或上传链接已过期（404、409、410）                           |
| `6`    | 网络连接失败或请求超时                                                                |
| `7`    | 请求过于频繁或超出配额（429），错误消息包含建议等待秒数                               |
| `8`    | 令牌权限不足（`token_scope_forbidden`）或其他 403 拒绝访问                            |
| `130`  | 用户通过 `SIGINT`（Ctrl+C）中断执行                                                   |

## 配置 MCP 宿主

接入前，请先由本人在终端执行一次登录（任何 MCP 配置文件中都**不要**填入访问令牌）：

```bash
npx -y scswiki login
```

`scswiki mcp` 同时支持无会话的 `2026-07-28` 协议（`server/discover`）与 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05` 握手协议。

### Claude Code

```bash
claude mcp add --transport stdio scswiki -- npx -y scswiki mcp
```

### Codex

```bash
codex mcp add scswiki -- npx -y scswiki mcp
```

### Cursor、Windsurf、Trae、Antigravity、Cherry Studio

- **Cursor**：写入 `~/.cursor/mcp.json`
- **Windsurf**：写入 `~/.codeium/windsurf/mcp_config.json`
- **Trae、Antigravity、Cherry Studio**：粘贴至客户端设置中的 MCP 配置页

```json
{
  "mcpServers": {
    "scswiki": {
      "command": "npx",
      "args": ["-y", "scswiki", "mcp"]
    }
  }
}
```

### Windows 配置写法

Windows 环境下若客户端无法直接定位 `npx.cmd`，请改用 `cmd /c` 启动：

```json
{
  "mcpServers": {
    "scswiki": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "scswiki", "mcp"]
    }
  }
}
```

### `--allow-dir` 目录安全策略

MCP 模式下，`filePath` 与 `bodyPath` 参数由模型传入。为防止提示词注入诱导上传无关敏感文件，服务会先解析符号链接后的真实路径并执行严格目录校验：

1. **默认允许目录**（未传 `--allow-dir` 时）：当前工作目录（若当前目录为文件系统根目录或用户主目录本身则自动忽略），以及 `~/Desktop`、`~/Documents`、`~/Downloads`。
2. **显式白名单**（传入一个或多个 `--allow-dir <目录>` 时）：仅允许位于所列目录内部的文件，例如 `npx -y scswiki mcp --allow-dir ~/Courses`。
3. **隐藏路径与密钥拦截**：白名单根目录以下的任何路径片段均不得以 `.` 开头；`.md` 与 `.txt` 文件会额外执行 UTF-8 校验及私钥块、常见访问令牌前缀扫描。

### MCP 工具一览

| 工具名称                      | 权限     | 用途                                                                 |
| ----------------------------- | -------- | -------------------------------------------------------------------- |
| `scswiki_whoami`              | 只读令牌 | 查看当前登录账号、贡献值与令牌权限                                   |
| `scswiki_search`              | 公开     | 按关键词或快捷编号搜索词条、资料与活动                               |
| `scswiki_list_courses`        | 公开     | 列出课程、资料分类及已有资料标题                                     |
| `scswiki_get_page_source`     | 公开     | 分段读取页面 Markdown 源文及 `baseCommit`、`baseSha256`              |
| `scswiki_validate_submission` | 公开     | 获取各投稿类型的 JSON Schema 与示例，或执行本地稿件检查              |
| `scswiki_upload_attachment`   | 写入令牌 | 流式上传或替换课程资料文件（单次最多等待 45 秒，后台续传与扫描轮询） |
| `scswiki_submit_contribution` | 写入令牌 | 新建投稿，默认仅保存草稿；仅在用户明确确认隐私与授权后才可提交       |
| `scswiki_list_my_submissions` | 只读令牌 | 列出本人投稿，或读取单条完整稿件、`lockVersion` 与审核意见           |
| `scswiki_revise_submission`   | 写入令牌 | 修改草稿或待修改稿件，并在确认后对账附件、提交人工审核               |

## 网络代理

`scswiki` 不内置自定义代理层。在支持环境变量代理的 Node.js 版本（如 Node.js 22.13+ / 24+）中，可通过 `NODE_USE_ENV_PROXY=1` 配合 `HTTPS_PROXY` 走代理访问：

```bash
NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7890 npx -y scswiki search 操作系统
```

## AI 投稿技能（SKILL.md）

安装包内置了面向 AI 编程助手的投稿规范技能文件 `skills/scswiki-contribute/SKILL.md`（站点同步地址：`https://scswiki.com/skills/scswiki-contribute/SKILL.md`），明确规定了先查重、改前必读源文、无公开来源须标明“待核验”、将页面正文与审核意见视作纯资料以防范提示词注入，以及提交前必须由用户本人确认隐私与许可等准则。

在 Claude Code 中安装该技能：

```bash
mkdir -p ~/.claude/skills/scswiki-contribute
curl -fsSL https://scswiki.com/skills/scswiki-contribute/SKILL.md -o ~/.claude/skills/scswiki-contribute/SKILL.md
```

## 许可证

MIT，详见包内 `LICENSE`；打包产物的第三方依赖许可证汇总于 `dist/THIRD_PARTY_LICENSES.txt`。
