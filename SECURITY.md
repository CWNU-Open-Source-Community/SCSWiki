# 安全说明

SCSWiki 公开内容页为静态文档站点，无需登录即可阅读，不添加第三方统计脚本。可选的账号会话 Cookie 与受限访问令牌仅用于登录、投稿和审核后端（`assistant-api`）。

## 访问令牌与设备授权安全机制

- **受限访问令牌（Scoped Access Tokens）**：供 `scswiki` CLI 与本地 MCP 服务使用的个人访问令牌仅接受 `Authorization: Bearer <token>` 请求头，权限范围严格限制为 `['contribute:read']` 或 `['contribute:read', 'contribute:write']` 两组。令牌主体不携带用户角色（`role`），读取与修改投稿及附件强制仅限本人所有（owner-only），即使令牌持有人是审核员或管理员，也无法用令牌审核或发布内容、访问后台、修改账号安全设置或签发新令牌。明文令牌仅在签发响应中返回一次，数据库只保存 SHA-256 `token_hash` 与展示前缀 `token_prefix`，不写入幂等缓存或审计日志；每账号最多持有 10 个有效令牌，密码修改、角色变更、账号封禁、账号合并与注销均会同步撤销令牌，过期或撤销令牌在保留期后由定时清理任务物理删除。
- **设备授权流程（Device Authorization Flow）**：`POST /auth/device/start` 仅保存设备码的 SHA-256 与 8 位用户码的 HMAC（10 分钟过期），轮询接口 `POST /auth/device/poll` 对过早轮询按 5 秒步进强制退避（最高 60 秒）。网页端 `inspect` 提示客户端自报信息与网络一致性；批准设备授权（`POST /auth/device/authorize`）与手动创建令牌（`POST /me/tokens`）均要求有效会话、Origin、CSRF 校验以及 10 分钟内的 Step-up 二次认证，且批准时只能保持或缩减所请求的权限范围。令牌在批准后的单次 `consumed` 事务中原子签发，并二次校验账号仍处于 `active` 状态。
- **`TOKEN_ROUTES` 默认拒绝与清空 Cookie 不变量**：根级 Bearer 门禁（`registerTokenGate`）在所有业务路由与请求体解析前执行。只要请求带有任何 `Authorization` 头，门禁立即将 `req.cookies` 清空为空对象（消除混淆代理人攻击，且无效令牌绝不回退至浏览器会话 Cookie），再以路由器匹配的 `req.method + ' ' + req.routeOptions.url` 精确核对 `TOKEN_ROUTES` 白名单；不在白名单内的所有路由（含 `/admin/**`、设备审批、令牌增删、账号与机器人接口、自动 `HEAD` 路由及未知路径）一律默认拒绝并返回 `403 token_scope_forbidden`。所有基于会话的 `guard()` 同时对 `req.bearer` 做二次拦截，且 CORS `allowedHeaders` 不允许跨站携带 `Authorization`。
- **`personal_access_tokens` 列级 `scs_app` 更新权限**：数据库迁移撤销了运行期角色 `scs_app` 在 `personal_access_tokens` 表上的表级 `UPDATE` 权限，仅授予 `last_used_at`、`revoked_at`、`revoked_reason` 三列的列级 `UPDATE` 权限（`REVOKE UPDATE` + 列级 `GRANT UPDATE`）。即使应用层出现缺陷，运行期数据库连接也无法篡改既有令牌的归属用户（`user_id`）、权限范围（`scopes`）、哈希（`token_hash`）或过期时间（`expires_at`）。

## 请勿提交

- `.env`、Token、API Key、部署凭据。
- 个人手机号、学号、身份证号、群号或内部系统链接。
- 需要登录才能访问的材料。
- 未授权的课件、试卷、答案或教材内容。

## 报告问题

如果你发现隐私泄露、密钥泄露或不应公开的内容，请通过 Issue 描述问题范围。不要在公开 Issue 中粘贴完整秘密值或个人信息。
