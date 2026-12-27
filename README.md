<div align="center">

# SCSWiki

面向西华师范大学计算机学院学生的非官方知识库。

[![CI](https://github.com/CWNU-Open-Source-Community/SCSWiki/actions/workflows/ci.yml/badge.svg)](https://github.com/CWNU-Open-Source-Community/SCSWiki/actions/workflows/ci.yml)
[![Deploy Pages](https://github.com/CWNU-Open-Source-Community/SCSWiki/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/CWNU-Open-Source-Community/SCSWiki/actions/workflows/deploy-pages.yml)
[![License: MIT](https://img.shields.io/badge/Code-MIT-blue.svg)](./LICENSE)
[![Content: CC BY-SA 4.0](https://img.shields.io/badge/Content-CC%20BY--SA%204.0-green.svg)](./LICENSE-CONTENT)

</div>

**线上访问：** [scswiki.com](https://scswiki.com/)

SCSWiki 试图把散落在学生之间的学习经验、工具入门、资料索引、办事提醒和贡献规范沉淀成一个可检索、可维护、可追溯的公共知识空间。它不是学校或学院的正式发布渠道，也不替代任何官方通知；涉及政策、流程、时间、地点、人员、考试、奖助、培养方案等高风险内容时，均应以公开正式来源为准。

## 项目定位

- **学生优先**：内容面向在校学生，尤其照顾新生从入学、学习到项目实践的真实路径。
- **可信优先**：通过 Front Matter、来源字段、页面状态和内容类型区分正式来源、经验内容、待核验内容与归档内容。
- **维护优先**：使用 VitePress、TypeScript、内容校验脚本、内部链接检查和 CI 流水线降低长期维护成本。
- **隐私优先**：不收录真实个人联系方式、学号、手机号、群号、内部系统链接或未经授权的课程材料。

## 内容体系

站点内容按学生常见场景组织，覆盖但不限于：

- 入门导航、常见问题和组织信息。
- 课程学习、开发工具与基础能力建设。
- 教师、实验室、升学、奖助等公开信息索引。
- 学习资料的合规整理与来源审查。
- 面向贡献者的写作规范、模板和自动化检查。

普通内容页需要声明 `title`、`description`、`category`、`audience`、`content_type`、`status`、`maintainers` 和 `sources`。缺少可靠来源的学校特定信息，应保持为 `status: needs-review`，不得包装成确定事实。

## 技术栈

- VitePress
- Vue 3
- TypeScript
- pnpm
- Vitest
- markdownlint
- GitHub Actions
- GitHub Pages
- Node.js assistant API（DeepSeek + DashScope）

## 本地开发

环境要求：

- Node.js `>=24.0.0`，CI 使用 24.x
- pnpm `9.15.4`，与 `package.json` 的 `packageManager` 一致

常用命令：

```bash
pnpm install
pnpm dev
pnpm check
pnpm build
pnpm preview
```

`pnpm check` 会依次运行类型检查、Markdown 检查、格式检查、内容校验、资料合规检查、内部链接检查、单元测试和生产构建。提交前请优先保证该命令通过。

## 持续集成

每个 PR 都并行运行下列检查。同一 PR 推送新提交后，GitHub Actions 会取消旧提交仍在进行的检查。

| 任务              | 本地复现方式                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `check`           | 运行 `pnpm install --frozen-lockfile` 后执行 `pnpm check`。                                                                             |
| `pg`              | 将 `SCS_TEST_DATABASE_URL` 指向独立的 PostgreSQL 17 测试实例，再运行 `pnpm test:pg`。测试账号需能创建数据库和角色。                     |
| `e2e`             | 先运行 `pnpm exec playwright install chromium`，再运行 `pnpm test:e2e`。设置 `SCS_CAPTURE_SHOTS_DIR` 为截图输出目录可一并运行截图用例。 |
| `cli-pack`        | 在 Linux、macOS 和 Windows 上运行 `node packages/cli/scripts/smoke-pack.mjs`，再用 Node.js 20 检查打好的安装包。                        |
| `mcp-conformance` | 运行 `node packages/cli/test/conformance/run.mjs`，用两个官方 MCP 客户端连接安装包。                                                    |
| `cli-e2e`         | 按 `pg` 的方式准备数据库，再运行 `pnpm test:cli`。                                                                                      |

可在 Actions 的 CI 页面手动运行检查。浏览器测试失败时，可在该次运行的产物中下载 Playwright 跟踪文件，保留 3 天。

## 目录结构

```text
.
├─ docs/                    # VitePress 站点内容
├─ docs/.vitepress/          # 站点配置、导航、侧边栏和主题扩展
├─ docs/public/              # 静态资源与自定义域名 CNAME
├─ assistant-api/            # 智能助手后端 API
├─ packages/cli/             # scswiki 命令行工具与本地 MCP 服务
├─ deploy/                   # 云服务器反代配置示例
├─ scripts/                  # 内容验证、资料检查、链接检查和测试脚本
├─ .github/                  # Issue Forms、PR 模板、CODEOWNERS 和 Actions
├─ CONTENT_GUIDE.md          # 内容可信度与写作规范
└─ CONTRIBUTING.md           # 贡献指南
```

## 部署

站点通过 GitHub Actions 构建并部署到 GitHub Pages。当前自定义域名由 `docs/public/CNAME` 配置为：

```text
scswiki.com
```

推送到 `main` 或在 `main` 上手动运行 Deploy Pages 时，流水线会复用上述检查。`check` 在构建前生成贡献者信息并设置线上 API 地址，构建一次后上传 `docs/.vitepress/dist`。全部检查通过后，部署任务才会发布这份产物。默认 `VITEPRESS_BASE=/`，适用于自定义域名部署。

## 贡献

欢迎提交内容修正、过期信息反馈、资料来源补充和工程改进。

- 不熟悉 Git：通过 Issue Forms 说明问题、页面 URL、建议修改和可公开访问的来源。
- 熟悉 Git：Fork 仓库，创建分支，修改后运行 `pnpm check`，再提交 Pull Request。
- 习惯命令行或 AI 助手：`packages/cli` 提供 `npx -y scswiki` 命令行工具和本地 `stdio` MCP 服务，可以搜索词条、修改页面、上传资料和投稿。先运行 `npx -y scswiki login`，在 [/account/device](https://scswiki.com/account/device) 核对代码并授权；令牌可随时在 [/account/#tokens](https://scswiki.com/account/#tokens) 撤销，只能用于投稿，不能审核或发布内容。给 AI 助手的投稿说明见 [SKILL.md](https://scswiki.com/skills/scswiki-contribute/SKILL.md)，用法见 [packages/cli/README.md](./packages/cli/README.md)。

贡献前请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [CONTENT_GUIDE.md](./CONTENT_GUIDE.md)。任何贡献都不应包含个人隐私、内部系统信息、未授权版权材料或无法公开核验的敏感内容。

## 许可证

- 代码：MIT License，见 [LICENSE](./LICENSE)。
- 文档内容：CC BY-SA 4.0，见 [LICENSE-CONTENT](./LICENSE-CONTENT)。

学校名称、校徽、学院标志或第三方商标不因本仓库许可证而获得再许可。
