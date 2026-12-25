# NOTICE

本仓库位于 GitHub 组织 [magpie-provider-Zey](https://github.com/magpie-provider-Zey/magpie-workbuddy)，是 **MYCF711/magpie-workbuddy** 0.1.8（提交 `5fc7823`，MIT，Copyright (c) 2026 MYCF711）的私有维护副本，在其上完成 2026-12-17 本地打磨与文档统一。完整 MIT 正文见 [LICENSE](./LICENSE)；逐版本改动与验证记录见 [CHANGELOG.md](./CHANGELOG.md)。

## 基线与本地改动

- 基线：`MYCF711/magpie-workbuddy` 0.1.8（commit `5fc7823`，MIT，Copyright (c) 2026 MYCF711）。
- 第三轮本地打磨（2026-12-17）在已安装副本上做的最小必要改动：
  - 新增 `src/redact.mjs`、`src/errors.mjs`、`src/request-gate.mjs`、`src/catalog-cache.mjs`、`src/echo-model.mjs`、`src/sse-stream.mjs`、`scripts/doctor.mjs`、`scripts/probe-live.mjs`；
  - 修改 `src/workbuddy/runtime.mjs`、`src/workbuddy/growth.mjs`、`src/workbuddy/bonus.mjs`、`src/sites.mjs`（仅注释）、`src/api.mjs`、`src/chat.mjs`、`src/openai-sse.mjs`、`src/model-context.mjs`、`scripts/`、`tests/` 与 README / CHANGELOG / NOTICE；
  - 参考同工作区已打磨插件（magpie-kbot / magpie-freepi / magpie-mcloud 的本地补丁集，MIT）的 SSE 安全网、错误分类、冷却与目录缓存模式，按 WorkBuddy 协议重写，未复制其服务框架或指纹；
  - 社区回归测试 `tests/community/filtered.test.mjs` 有一条断言适配了新增的 `reasoning` 双写字段（从逐字节相等改为逐帧字段比对），其余 317 条保持原样；
  - 模型对外 id 未改；2026-12-17 指纹结论只写进注释与文档（`deepseek-v4.1-flash` 两区判 1214，`workbuddy-ai/deepseek-v4.1-flash-sg` 待查）。
- 第四轮文档统一（2026-12-17）：README / NOTICE / CHANGELOG 按 bohr 风格重写；新增 `assets/icon.png`（与 `src/workbuddy-icon.mjs` 内嵌图标同源）、`.gitattributes`、`.github/workflows/test.yml`；`package.json` 仓库字段指向 `https://github.com/magpie-provider-Zey/magpie-workbuddy` 并加入 `assets`。本轮不改插件代码、测试语义、已安装插件目录与补丁集。
- 第五轮本地改动（2026-12-17，模型 id 清理）：按 marvis / bohr 的显示名规则，把 `workbuddy-ai` 的 `deepseek-v4.1-flash-sg` 对外公开为 `deepseek-v4.1-flash-1214-sg`（显示名 `DeepSeek V4.1 Flash 1214 (SG)`），上游 `apiId` / `api.id` 仍为 `deepseek-v4.1-flash-sg`，旧 id 保留为请求别名；国服 `workbuddy` 不映射。改动 `src/sites.mjs`、`src/workbuddy/runtime.mjs`、`src/echo-model.mjs`、`scripts/doctor.mjs`、`tests/model-id-alias.test.mjs`（新增）、4 个社区测试文件与 README / CHANGELOG / NOTICE。来源为作者本人对本插件安装副本的本地改动，不含第三方代码。
- 第七轮本地改动（2026-12-24，模型 id / 能力位 / 报错归属排查）：
  - `src/sites.mjs`：移除 `workbuddy-ai` 的 `noImages: /^glm-/`（2026-10-13 旧探测；2026-12-24 实发两区 `glm-5.3` / `glm-5.4` / `glm-5.3-flash` / `glm-5.2` 都能读图）。
  - `src/workbuddy/runtime.mjs`：`OFF_TAKEN` 扩到两区 hy4 家族（`hy4.1-flash` / `hy4.1-flash-paid` / `hy4std` / `hy4flash` / `hy4flash-free`）——实时目录标 `onlyReasoning: true`，但 2026-12-24 实发 `none` 关思考（0 reasoning tokens）；`kimi-k2.8-preview` / `kimi-k3-1` / `glm-5.3` 等不列 none。
  - `src/errors.mjs` / `src/echo-model.mjs` / `src/workbuddy/runtime.mjs`：非 2xx 加 `x-magpie-error-model`（实际发往上游的 id）与 JSON `model` / `error.model`；上游 400 与 `explained` 正文逐字保留只加头；流内超时错误帧带 `error.model`。
  - 测试与文档：新增 `tests/id-audit-20261224.test.mjs`；`tests/community/usage.test.mjs`、`tests/community/declared-images.test.mjs` 从「AI GLM 不收图」改为按实时字段；README / ERROR-CODES / docs/ARCHITECTURE / CHANGELOG 同步。
  - 来源为作者本人对本插件安装副本的本地改动，不含第三方代码。
- 第十轮本地改动（2026-12-26，模型免费额度用完的 429 不再冻结整个账号）：
  - `src/errors.mjs`：新增 `WINDOW_PATTERN` 与 `HINTS.window_limit`，把 WorkBuddy 免费模型窗口用完的 429（`usage exceeds frequency limit … reset at …` / `使用量已超出频率限制 … 切换其他模型`）归为 `window_limit`（`cooldown: false`），不再触发账号级限流冷却；code 仍 `rate_limited`、type `insufficient_quota`。
  - 测试与文档：`tests/errors.test.mjs` 新增分类断言与「另一模型照常 200」loader 测试；README / ERROR-CODES / CHANGELOG 同步。
  - 来源为作者本人对本插件安装副本的本地改动，不含第三方代码。
- 第九轮本地改动（2026-12-26，免费额度窗口样式统一与国际服 50M 上限修正）：
  - `src/workbuddy/runtime.mjs`：`FREE_WINDOW_AI.cap` 由 `1e8` 改为 `5e7`（本机账本 5 次国际服 deepseek 首次 429 都在窗口内累计 49.7M～50.25M token）；免费窗口名统一为 `免费额度 · <模型显示名>`（新增 `freeWindowName`，从目录缓存取名）；`usage()` 组装卡片去掉 `amount`/`limit`/`unit`/`display`，只留百分比与重置时间；`usage.quota` 窗口去掉 `display`。
  - 测试与文档：`tests/community/freewindow.test.mjs`、`tests/community/usage.test.mjs`、`tests/free-quota-20261226.test.mjs` 更新断言；README / CHANGELOG 同步。
  - 来源为作者本人对本插件安装副本的本地改动，不含第三方代码。
- 第八轮本地改动（2026-12-26，免费模型独立限额进卡片）：
  - `src/echo-model.mjs`：`rewritePayload` 新增 `onUsage` 回调（成功响应解析后交出 `usage`，不改变是否改写的返回值）；`normalizeSuccessResponse` 透传 `onUsage`，JSON 门槛放宽到含 `usage` / `quota`。
  - `src/workbuddy/runtime.mjs`：从成功响应 `usage.quota` 采集免费模型（`shared_models` 为空数组）的 `percent` / `reset_at`，按账号存 `~/.cache/magpie/workbuddy-free-quota-<site>.json`；`usage()` 追加 `<model> free quota` 只展示窗口（set aside），与账本估算窗口覆盖同一模型时不重复。
  - 测试与文档：新增 `tests/free-quota-20261226.test.mjs`；README / CHANGELOG 同步。
  - 来源为作者本人对本插件安装副本的本地改动，不含第三方代码。
- 第六轮本地改动（2026-12-19，版本对齐）：`workbuddy` 与 `workbuddy-ai` 的免费模型 `deepseek-v4.1-flash` 对外公开为 `deepseek-v4.1-flash-1214`（显示名 `DeepSeek V4.1 Flash 1214`），上游 `apiId` / `api.id` 仍为 `deepseek-v4.1-flash`，旧 id 保留为请求别名；回显归一、额度窗口别名、静态检查、README 与测试同步。来源为作者本人对本插件安装副本的本地改动，不含第三方代码。
- 基线快照与可重放补丁集保存在维护者本地补丁目录（不随仓库分发）；重装或升级后先运行 `reapply.ps1`。

## magpie-community/plugins

- 仓库：https://github.com/magpie-community/plugins
- 许可：MIT
- 版权：Copyright (c) 2026 magpie-community contributors
- 吸收内容：
  - `packages/workbuddy/index.mjs`（0.2.20，commit `add66fc9543d5e18732b0c8ba3a295e754c3bddd`）：WorkBuddy 双 provider 的登录、刷新、会话、模型目录、流式、额度、签到、错误分类实现；该包的 29 个测试文件（318 条）原样作为兼容回归导入 `tests/community/`。
  - `packages/codearts`：SSE 折叠与 tool_calls 合并思路（`src/openai-sse.mjs`）。
  - `packages/zen-free`：Chat accumulator、SSE 帧解析与上限（`src/openai-sse.mjs`）。
  - `packages/raccoon`：OAuth loopback 校验、refresh 单飞与短回放（`src/oauth-pkce.mjs`、`src/refresh-lock.mjs`）。

## Betsy20/magpie-Jet-Hub

- 仓库：https://github.com/Betsy20/magpie-Jet-Hub
- 许可：MIT
- 版权：Copyright (c) 2026 dsh-codearts-auth contributors
- 吸收内容：
  - `vendor/lib/buddy.js` / `buddy-oauth.js`：WorkBuddy 认证端点、产品头、登录超时与 scoped/config 双目录并集结论。
  - `vendor/lib/buddy-compensation.js`：限时补偿状态 / 领取端点与「成功响应没有 data」判据。
  - `vendor/lib/buddy-growth.js`：签到 / 成长任务端点参考（未接入盲盒、抽奖、旅行等一次性任务）。
  - 独立改写为 magpie 钩子；没有复制其 Cordis / DSH 服务框架，没有采用其 `CodeBuddyIDE/4.12.2` 客户端指纹，也没有接入其余额选号逻辑。

## Ghandi/workbuddy-pro

- 仓库：https://gitee.com/Ghandi/workbuddy-pro
- 许可：MIT
- 版权：Copyright (c) 2026
- 吸收内容：
  - `lib/events.mjs`：成长中心的三套客户端指纹（desktop / web / 微信小程序）与事件形状，以及任务判据表（`specs`）与手动任务说明（`manualTasks`）。
  - `lib/engine.mjs`：一轮执行的实测节奏与保底规则——小程序族 45 秒 + 0~10 秒抖动（连发会被上游回滚）、上报后回读进度才领、`已领取 / 限领一次` 不重试、补签按目标日期去重、领奖扫尾覆盖未适配的新任务码。
  - 改写为 `src/workbuddy/events.mjs` 与 `src/workbuddy/growth.mjs`：去掉其看板、独立服务与定时器，只保留「跑一轮」的逻辑，接进 magpie 的 `auth.checkin`。
  - 没有复制其 provider 层（本仓库的 provider 来自 magpie-community/plugins），也没有复制其账号存储、页面与 settings。

## WorkBuddy 官方应用图标

- 来源：WorkBuddy 官方 Windows 客户端安装包 `https://download.codebuddy.cn/workbuddy/saas/win32-x64-user/WorkBuddy-win32-x64-user-5.9.3.42398134-d4692421.exe`（2026-11-03 读取），`.rsrc` 里 RT_ICON 组的 256×256 一档，sha256 `f101c1e777dac49e31359f97130d1d34267c175f0e6dda0ee89c057926785758`。
- 用途：仅用于在 magpie 中标识 WorkBuddy 服务；内嵌为 PNG data URI（`src/workbuddy-icon.mjs`），`assets/icon.png` 为同一份 PNG 的解码副本，不修改图形。
- 对照：官网 / 文档站 / 国际站三处 favicon 是同一份 `assets/logo.svg`，其 `rect` 的 `rx="20"`（40 宽的一半）为正圆，放进 magpie 的圆角方框容器会四角留空，故不采用。
- WorkBuddy 名称与图标归腾讯及其关联方所有；本项目不以 MIT 许可再授权该商标素材。

## MYCF711 自有 MIT 插件 / 脚手架

- `magpie-plugin-scaffold` — https://github.com/MYCF711/magpie-plugin-scaffold
  - 目录结构、九钩契约、检查 / 打分 / 发布脚本、错误码规范、测试结构。
- `magpie-magicrew-auth` — https://github.com/MYCF711/magpie-magicrew-auth
  - `src/model-context.mjs` 的递归索引与 TTL 缓存模式；工具 schema 兼容改写思路与边界（`src/tool-schema.mjs`）；`renewOnce` 按 siteId + account 去重（`src/refresh-lock.mjs`）。
- `magpie-officeace` — 刷新单飞的键控思路（`src/refresh-lock.mjs`）。
- `magpie-trustoken-auth` — PKCE S256 / loopback 回调（`src/oauth-pkce.mjs`）。
- `magpie-loomy-auth` — 挂载测试结构（`tests/mount.test.mjs`）。

以上项目的版权归各自作者所有，按 MIT 许可使用。本项目自身同样以 MIT 许可发布；本仓库与 WorkBuddy / 腾讯没有关联，协议信息来自对桌面客户端的静态分析与真机验证。
