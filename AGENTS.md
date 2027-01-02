# AGENTS.md

本仓库是 SCSWiki：面向西华师范大学计算机学院学生的非官方学生知识库。后续自动化代理和维护者应优先保护内容可信度、隐私和可维护性。

## 目录结构

- `docs/`：VitePress 站点内容。
- `docs/.vitepress/`：站点配置、导航、侧边栏和主题扩展。
- `docs/.vitepress/mobile-bundle.ts`：移动端离线数据包（`/mobile-bundle/v1/`）构建生成与开发预览中间件，不写入 `docs/public/`。
- `docs/.vitepress/theme/components/`：Vue 组件。
- `docs/public/`：静态资源。
- `assistant-api/`：智能助手与投稿后端。
- `packages/shared/`：前后端共用的类型、校验和常量。
- `packages/cli/`：npm 包 `scswiki`，提供 `npx -y scswiki` 命令行和本地 `stdio` MCP 服务。用户在 `/account/device` 授权，在 `/account/#tokens` 管理令牌；令牌只能投稿，不能审核或执行管理操作。`packages/cli/skills/scswiki-contribute/SKILL.md` 在构建时原样发布到 `/skills/scswiki-contribute/SKILL.md`，不要在 `docs/public/` 另放副本。该包不得增加运行时依赖，改动后运行 `node packages/cli/scripts/smoke-pack.mjs`。
- `scripts/`：内容验证、内部链接检查和测试代码。
- `.github/`：Issue Forms、PR 模板、CODEOWNERS 和 GitHub Actions。

## 常用命令

- `pnpm install`：安装依赖。
- `pnpm dev`：启动本地开发服务器。
- `pnpm build`：生产构建。
- `pnpm preview`：预览生产构建结果。
- `pnpm check`：运行类型、格式、Markdown、内容、链接、测试和构建检查。

## 编码和工程规范

- 使用 UTF-8、TypeScript、Vue 3、VitePress 和 pnpm。
- 站点保持静态：不引入 React、Nuxt、SSR 服务或大型 UI 框架，构建过程不得依赖投稿后端、数据库或对象存储。
- 数据库只允许用于 `assistant-api/` 的账号、投稿、审核、贡献值与任务队列（PostgreSQL；Redis 仅存可丢失的限流和缓存数据）。公开内容仍以 Git 仓库为准。
- 投稿后端不可用时，所有静态页面必须仍可阅读。
- 不关闭 TypeScript 严格检查来规避错误。
- 不通过删除测试、关闭规则或忽略错误来让检查通过。
- CI 中使用 `format:check`，不要自动修改文件。

## 内容规范

- 使用简体中文，语气直接、准确、面向学生。
- 学校特定政策、人员、联系方式、课程规则、办事流程等内容必须有可靠公开来源。
- 缺少可靠来源时，只创建 `status: needs-review` 的待核验模板。
- 不写真实个人联系方式、学号、手机号、私人或非公开群号、内部系统链接或隐私信息（本站公开官方交流 QQ 群 `1036399266` 除外）。
- 不使用未经授权的校徽、学院标志或受版权保护的课程材料。
- 页面 URL 使用稳定的英文小写短横线命名。

## Front Matter

普通内容页应包含：

- `title`
- `description`
- `category`
- `audience`
- `content_type`
- `status`
- `maintainers`
- `sources`

`content_type` 仅允许：`official-source`、`verified`、`experience`、`archived`。

`status` 仅允许：`draft`、`active`、`needs-review`、`archived`。

## 完成定义

一次变更只有在以下条件满足后才算完成：

- 相关页面可构建且内部链接有效。
- 高风险内容没有无来源冒充正式信息。
- `pnpm check` 通过。
- `pnpm build` 通过。
- 文档说明与实际脚本一致。
