<div align="center">

<img src="assets/icon.png" width="112" alt="WorkBuddy 双区">

# WorkBuddy 双区 for magpie

### 一个插件包两张卡：国服 `workbuddy` 与 国际版 `workbuddy-ai`，登录态、模型目录、额度互不覆盖。

[![version](https://img.shields.io/badge/version-0.1.8-111111)](CHANGELOG.md)
[![providers](https://img.shields.io/badge/providers-workbuddy%20%2B%20workbuddy--ai-2f81f7)](#通道)
[![models](https://img.shields.io/badge/models-21%20%2B%2031-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>MYCF711/magpie-workbuddy</code> 0.1.8 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与腾讯 / WorkBuddy 没有隶属或合作关系。
> 私人仓库，请勿外传或公开分发。

把 [magpie](https://usemagpie.ai) 接到腾讯 WorkBuddy 国服（`copilot.tencent.com`）与国际版 WorkBuddy AI（`www.workbuddy.ai`）。一个插件包导出两个独立供应商：共享协议核心，各自拥有登录态、模型目录、额度与图标；保留 `magpie-community/plugins` WorkBuddy 0.2.20 的完整行为，并补上 scoped 双目录、国服限时补偿与成长中心（默认关闭）。

## 通道

| Provider id | 显示名 | 端点 | API | Messages | 每日签到 | 限时补偿 |
|---|---|---|---|---|---|---|
| `workbuddy` | 腾讯 WorkBuddy | `https://copilot.tencent.com/v2` | Chat Completions | ✅ Claude 系 | ✅ | ✅ |
| `workbuddy-ai` | 国际版 WorkBuddy AI | `https://www.workbuddy.ai/v2` | Chat Completions | ❌ | ❌ | ❌ |

- 一个包，两个具名导出：`WorkBuddyAuthPlugin` 与 `WorkBuddyAIAuthPlugin`（`index.mjs`）。magpie 把每个导出当成独立插件实例，两组 `auth`、两组账号、两份模型目录与额度，不会串号；两个 provider 共用 WorkBuddy 官方应用图标。
- 共享核心在 `src/workbuddy/runtime.mjs`；差异只在 `src/sites.mjs` 的站点适配表：provider id、端点、客户端指纹、登录平台、静态模型、按 provider 的公开模型 id 映射（`modelIds`）、Messages / 签到 / 补偿开关与图标。共享模块只接收 `site` 参数，不按 host 写分支。
- 出站请求统一带 WorkBuddy 官方客户端指纹（`User-Agent: WorkBuddy/<app> ... CLI/<cli>`、`x-ide-version`、`x-agent-runtime` 等）；不使用 `magpie/<version>`、`node` 或默认 UA。
- 国服 `claude-*` 模型走 Anthropic Messages 路由（`<endpoint>/v1`），其余模型走 Chat Completions（`<endpoint>/v2`）；国际版没有 Messages 路由，所有模型走 Chat。
- 企业 / 团队账号登录时保留企业 id，之后每个模型、额度与对话请求都带 `X-Enterprise-Id` / `X-Tenant-Id`；个人号不会被误当成企业号。
- 请求体兼容：`gzip`、默认思考档位、工具 schema 改写、system prompt 迁移、`content_filter` 截断、空工具调用、工具结果后继续对话等社区行为全部保留。

### 回显与 SSE

- 成功响应的 `model` 统一改写为请求的**裸公开模型 id**：请求模型先经 `canonicalModelIdOf` 归一（公开 id、上游 `apiId`、旧 id 别名、剥掉 provider 前缀），非流式 JSON 的 `model`、Anthropic Messages `message_start` 的 `message.model` 与流式每个 SSE 帧的 `model`（含 usage 帧）都写回该公开 id；上游返回未登记的 raw id、日期快照 id 或显示名同样收敛，不把上游 raw id 透传给宿主；`usage` 字段逐值不变。loader 无论字符串、bytes 还是 native Messages 请求都会提取请求 model；响应缺 `content-type` 或为 `text/plain` 时先嗅探 JSON / SSE 再改写，嗅探与 JSON 主体读取同样受首包 / 空闲超时约束（超时返回 504 错误帧）。SSE 判定收紧为 `data:` 负载是完整可解析 JSON 或 `data: [DONE]`；以 `:` 或 `data: note` 开头的纯文本不判 SSE、不补 `[DONE]`，原样返回。嗅探遇到未闭合的 JSON SSE 首帧（超过 1024 字符、分多块到达）会继续读到事件闭合或 64 KiB 硬上限，不会因截断误判为纯文本而泄漏 raw model。
- `reasoning_content` ↔ `reasoning` 在 JSON message、SSE delta/message、`foldOpenAI` 与 `singleShotToSSE` 中双写。
- SSE 按事件转换：跨 chunk 拼行，保留 LF/CRLF、空行、注释与未改动的多行 `data:`；多行 `data:` 按规范拼接，改写时输出单行；缺少 `data: [DONE]` 时补齐；收到 `[DONE]` 停读并取消上游；Anthropic Messages（native）流不补 `[DONE]`。
- 首包超时默认 60 秒，流式空闲超时默认 120 秒（`WORKBUDDY_FIRST_PACKET_TIMEOUT_MS` / `WORKBUDDY_STREAM_IDLE_TIMEOUT_MS`）；超时返回 504 或流内错误帧并附中文 hint；客户端中止返回 499。

### 错误、冷却与节流

- 429 解析并透传 `Retry-After`（秒或 HTTP 日期），按账号本地冷却（默认 60 秒，封顶 30 分钟，`WORKBUDDY_RATE_LIMIT_COOLDOWN_MS` / `WORKBUDDY_MAX_RATE_LIMIT_COOLDOWN_MS`）；冷却期内直接返回 429，不发上游。
- 403 拆三类：风控（`risk_control`，指数退避 30 秒起、封顶 10 分钟、成功清零）、内容过滤（`content_filtered`）、权限不足（`permission_denied`）；通过 `X-WorkBuddy-Error-Kind` 响应头与中文 hint 区分，权限与内容不冷却。
- 402 / 404 / 5xx / Timeout / Abort 给中文 hint；400 与已解释错误保持原行为与上游原文；错误码遵守 `ERROR-CODES.md` 词表。401 登录失效由 runtime 的 `signedOut` / `keyRefused` 处理并保留 `X-Magpie-Sign-In` 状态。
- 错误消息、刷新失败原因、额度摘要、目录错误、成长中心与补偿日志经 `src/redact.mjs` 脱敏（Bearer/Basic、JWT、`sk`/`pk`/`ck` 等 key、token 字段、鉴权头、URL 查询参数）；普通文本与模型名不误伤。
- 按账号请求闸（`src/request-gate.mjs`）：同账号请求起点最小间隔默认 100ms（`WORKBUDDY_MIN_INTERVAL_MS=0` 关闭），账号之间隔离；两区 `maxConcurrency` 为 4。

### 调优与超时（环境变量）

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `WORKBUDDY_MIN_INTERVAL_MS` | `100` | 同账号请求起点的最小间隔（毫秒）；`0` 关闭节流 |
| `WORKBUDDY_RATE_LIMIT_COOLDOWN_MS` | `60000` | 429 未给 `Retry-After` 时的冷却（毫秒） |
| `WORKBUDDY_MAX_RATE_LIMIT_COOLDOWN_MS` | `1800000` | 429 冷却上限（30 分钟） |
| `WORKBUDDY_RISK_COOLDOWN_MS` | `30000` | 403 风控冷却起点（毫秒），指数翻倍 |
| `WORKBUDDY_MAX_RISK_COOLDOWN_MS` | `600000` | 403 风控冷却上限（10 分钟） |
| `WORKBUDDY_FIRST_PACKET_TIMEOUT_MS` | `60000` | 等待上游响应首包的超时（毫秒，落 504） |
| `WORKBUDDY_STREAM_IDLE_TIMEOUT_MS` | `120000` | 流式响应空闲超时（毫秒，发错误帧并补 `[DONE]`） |
| `WORKBUDDY_CATALOG_TTL_MS` | `60000` | 模型目录成功缓存 TTL |
| `WORKBUDDY_CATALOG_STALE_MS` | `300000` | 目录失败时 last-good 兜底窗口 |

## 模型目录

登录后目录来自账号自己的 `/v3/config`（`cli` agent 列表），可覆盖上下文、输出上限、思考档位、图片能力、倍率与折扣；读不到时回退内置静态快照，不会把列表清空。打开「增强模型目录」时合并账号的 scoped 主目录（`/console/enterprises/personal/models`）与 `/v3/config`：两边 id 取并集，scoped 元数据优先，config 补集并叠加促销。

- **上下文显示**：真实上下文 ≥ 1,000,000 的模型 `limit.context` 统一写 `1,000,000`（前端 `ctxShort` 显示 `1M`，不写 `1,048,576` 让前端变 `1.0M`）；不足 1M 保留真实值，并写模型 `tag` 为 `Math.round(context/1000)+"K"`（如 `960K`、`400K`、`272K`、`116K`、`40K`）。上游 `tag` 或 `tags` 数组里的非上下文 tag（如 `craft`、`限时免费`；上下文数字 tag 与 `vip` 等不可用标记不展示）合并为 `K · 原tag`（紧凑形式 `K·原tag`，按 code point 截断，总长 ≤ 16 字且不切出孤立代理）；1M 模型不加 K tag，仅保留上游非空 tag（如 `glm-5.2` 的 `tags: ["craft"]` → `craft`；`hy3` 192K + `tags: ["craft"]` → `192K · craft`）；上下文缺失时不写 `limit.context` 也不写上下文 tag；`limit.output` 只在有有限正数时写，不猜 `0`。
- **显示名**：`configModels` / `liveModels` / `modelOf` 统一校验显示名的字母数字串包含公开模型 id 的字母数字串（前端 `rawId` 规则），缺失时补 id 后缀或追加 `(id)`，避免前端把 raw id 作为小字露出；同供应商显示名保持唯一。
- **账号可用性过滤**：按上游目录明确给出的字段过滤——`disabled` / `enabled:false` / `available:false` / `visible:false` / `show:false` / `presentation.visible:false` / `access:false` / `status` / `availability` / `accessStatus` 任一不可用、`tags` 里按整词边界匹配的 `vip` / `lock` / `locked` / `pay` / `paid` / `premium` / `disabled` / `unavailable`（不误删 `block-context`、`prepaid`、`unlocked`）、`requiredPlan` 类套餐字段（只按账户套餐覆盖需求的方向匹配，如 `Pro Max` 满足 `Pro`、`Pro` 不满足 `Pro Max`；拿不到套餐信息时保守过滤），以及目录页显式的账号可用模型白名单。**显式禁用/不可用模型永不列出、永不发上游**：过滤结果为空时回退只放宽账号/套餐门槛（allowlist 与 `requiredPlan`），`disabled` / `available:false` / `status` / `tags` 等显式不可用项不会因回退重新出现；全部显式禁用时按空目录失败，由上层回退 last-good / 静态表。rawIds 兜底仍排除 text-to-image 等非 chat 行；静态兜底同样剔除显式不可用条目，且全过滤时返回空表、不回退原表（套餐门槛在静态兜底可放宽）。loader 对目录中显式禁用/不可用的模型直接返回 404（`model_not_found`）本地拒绝，不调用上游 chat；普通聊天未缓存目录时（包括静态已知模型和客户端自带 `reasoning_effort` 的请求）也先读一次目录做禁用检查，native Messages 保持不冷读目录的契约。目录读不到时不因目录故障拦聊天。无法获知权限字段时保留账号配置目录，不凭猜测删模型。

目录缓存见 `src/catalog-cache.mjs`：TTL 60 秒 + single-flight + last-good 5 分钟，**失败不缓存**；`FREE_ONLY` 路径禁用 stale，避免按旧价格放行付费模型；缓存键为账号身份的 SHA-256 前缀，不存明文凭据。`src/model-context.mjs` 读取坏 JSON 或缺失文件时不缓存失败，保留 last-good。

双区对照（2026-12-17 登录态观测；实时目录随账号与上游上下架变化，以 magpie 模型页为准；下表上下文为真实值，>= 1M 统一写 1,000,000，< 1M 另带 K tag）：

| 区 | Provider id | 实时模型（12-17） | 静态兜底 | Messages | 每日签到 | 限时补偿 |
|---|---|---|---|---|---|---|
| 国服 | `workbuddy` | 21 | 15 | ✅ Claude 系 | ✅ | ✅ |
| 国际服 | `workbuddy-ai` | 31 | 16 | ❌ | ❌ | ❌ |

### 国服 `workbuddy` 实时目录（21）

| 模型 id | 上下文 |
|---|---:|
| `fast-model` | 300,000 |
| `balanced-model` | 300,000 |
| `deep-model` | 300,000 |
| `hy4std` | 960,000 |
| `hy4flash` | 960,000 |
| `hy4flash-free` | 960,000 |
| `deepseek-v4.1-flash-1214` | 1,000,000 |
| `deepseek-v4-pro` | 1,000,000 |
| `minimax-m4` | 1,000,000 |
| `minimax-m4-highspeed` | 1,000,000 |
| `minimax-m3.1-flash` | 1,000,000 |
| `glm-5.4` | 1,000,000 |
| `glm-5.3` | 1,000,000 |
| `glm-5.3-flash` | 1,000,000 |
| `glm-5.2` | 1,000,000 |
| `space-bunny` | 1,000,000 |
| `kimi-k3.1-pro` | 1,000,000 |
| `kimi-k3-1` | 1,000,000 |
| `kimi-k2.8-preview` | 1,000,000 |
| `step-5` | 1,000,000 |
| `mimo-v2.6-pro` | 1,000,000 |

### 国际服 `workbuddy-ai` 实时目录（31）

| 模型 id | 上下文 |
|---|---:|
| `auto` | 176,000 |
| `max-model` | 272,000 |
| `hy4std` | 960,000 |
| `hy4flash` | 960,000 |
| `hy4flash-free` | 960,000 |
| `deepseek-v4.1-flash-1214` | 1,000,000 |
| `deepseek-v4.1-flash-1214-sg` | 1,000,000 |
| `gpt-6.3-astra` | 1,000,000 |
| `gpt-6.2-astra` | 1,000,000 |
| `gpt-6-astra` | 1,000,000 |
| `gpt-6.2-sol` | 1,000,000 |
| `gpt-6.1-sol` | 1,000,000 |
| `gpt-6-sol` | 1,000,000 |
| `gpt-6.1-terra` | 1,000,000 |
| `gpt-6-luna` | 1,000,000 |
| `gpt-5.6-sol` | 1,000,000 |
| `gpt-5.6-terra` | 1,000,000 |
| `gpt-5.6-luna` | 1,000,000 |
| `grok-4.7` | 500,000 |
| `gemini-3.8-flash` | 1,000,000 |
| `gemini-4-hydrogen` | 1,000,000 |
| `gemini-4-argon` | 1,000,000 |
| `glm-5.4` | 1,000,000 |
| `glm-5.3` | 1,000,000 |
| `glm-5.3-flash` | 1,000,000 |
| `kimi-k3.1-pro` | 1,000,000 |
| `kimi-k3.1-pro-highspeed` | 1,000,000 |
| `kimi-k3` | 1,000,000 |
| `minimax-m4` | 1,000,000 |
| `minimax-m3.1-flash` | 1,000,000 |
| `step-5` | 1,000,000 |

### 静态兜底表（`src/sites.mjs`）

未登录或 `/v3/config` 读取失败时使用；实时目录可以上架 / 下架模型并覆盖上下文、思考档位与倍率。对外列出的公开模型 id 按下方「模型 id 对照」映射（上游 id 留在 `apiId` / `api.id`）。

- 国服 `workbuddy`（15）：`auto`、`hy4-preview-f`、`hy3`、`hy3-x`、`deepseek-v4.1-flash-1214`（上游 `deepseek-v4.1-flash`）、`glm-5.3`、`glm-5.3-flash`、`glm-5.2`、`glm-5.1`、`glm-5v-turbo`、`minimax-m3`、`kimi-k3-1`、`kimi-k2.7`、`kimi-k2.6`、`deepseek-v4-pro`。
- 国际服 `workbuddy-ai`（16）：`default-model`、`fast-model`、`balanced-model`、`primary-model`、`deep-model`、`gpt-5.5`、`gpt-5.4`、`gpt-5.3-codex`、`gemini-3.1-pro`、`gemini-3.5-flash`、`glm-5.3`、`glm-5.2`、`hy3`、`kimi-k3`、`kimi-k2.6`、`minimax-m3`。

### 模型 id 对照（2026-12-17 / 2026-12-19 清理）

| Provider | 公开模型 id | 显示名 | 上游 id（`apiId` / `api.id`） | 旧 id（请求别名，不列出） |
|---|---|---|---|---|
| `workbuddy` | `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | `deepseek-v4.1-flash` | `deepseek-v4.1-flash` |
| `workbuddy-ai` | `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | `deepseek-v4.1-flash` | `deepseek-v4.1-flash` |
| `workbuddy-ai` | `deepseek-v4.1-flash-1214-sg` | DeepSeek V4.1 Flash 1214 (SG) | `deepseek-v4.1-flash-sg` | `deepseek-v4.1-flash-sg` |

- 显示名的字母数字串（忽略大小写与标点）与模型 id 一致，同供应商内无重名；两区 `deepseek-v4.1-flash` 的公开 id 都是 `deepseek-v4.1-flash-1214`，`workbuddy-ai` 的 `-sg` 是 `deepseek-v4.1-flash-1214-sg`。
- 上游请求仍发 raw id（`deepseek-v4.1-flash` / `deepseek-v4.1-flash-sg`）：实时目录、`provider.models` 与静态 `configModels` 对外列出公开 id 并保留 `apiId` / `api.id`；loader 出站时把公开 id、旧别名与 magpie 传入的 `api.id` 统一换回上游 id，成功响应回声写回公开 id。
- 上下文 1,000,000、effort `none, low, high, max`（默认 high）与能力字段保留；`OFF_TAKEN`、限量表（`CN_ESTIMATED_WINDOWS` / `FREE_WINDOW_AI` 的 aliases 含新公开 id 与旧 id）、`free_only` 与默认 effort 匹配同步新 id。

### 2026-12-17 指纹核对

- `workbuddy/deepseek-v4.1-flash` 与 `workbuddy-ai/deepseek-v4.1-flash` 在 2026-12-17 的模型实验室指纹（3489，3 样本）中判为 **DeepSeek V4.1 Flash 1214**；2026-12-19 已按版本对齐红线把两区该模型公开成 `deepseek-v4.1-flash-1214`（显示名 `DeepSeek V4.1 Flash 1214`），上游 id 不变、旧 id 仍作请求别名。
- `workbuddy-ai/deepseek-v4.1-flash-sg`（实时目录里的付费 / 同家族 id 的旧写法）现公开为 `workbuddy-ai/deepseek-v4.1-flash-1214-sg`，上游 id 仍是 `deepseek-v4.1-flash-sg`；该上游 id 当轮不在指纹名单，版本**待查**；`OFF_TAKEN` 仍把它与 `deepseek-v4.1-flash` 一起当作可关闭思考的同一家族。
- 响应体里的 `model` 统一写回请求的公开 id（不把 raw id 透传给宿主），但回声本身不当作版本证据。

## 登录与续期

`magpie plugin login workbuddy` / `magpie plugin login workbuddy-ai` 提供三种方式：

1. **浏览器登录**：打开站点自己的登录页，按桌面客户端的方式轮询 token 与 account，最多 5 分钟，不经过第三方中转。
2. **桌面客户端登录态**：只读读取本机 WorkBuddy 客户端自己的登录文件，不修改；5.6 以后加密的登录文件无法由外部解密，会明确提示改用浏览器登录。
3. **API Key**：在站点 `/profile/keys` 创建；插件按官方 CLI 的方式同时发送 `X-API-Key` 与 `Authorization: Bearer`。API Key 只用于推理，查不到积分余额（WorkBuddy 自身客户端的限制），卡片不会伪造 0。

- 账号按 `uid` 区分，同一账号重复登录是替换，不会生成重复卡片；企业 / 团队账号在登录页选择团队后保留企业 id，同一人的个人号与企业号显示为两张卡。
- **自动续期**：访问令牌到期前 60 秒内，请求前先刷新；到期前 5 分钟 magpie 调用 `auth.refresh`（`refreshLead: 300000`）。一次性 `refresh_token` 全程单飞：请求前、额度前与 `auth.refresh` 共用同一把锁，并发等待者合并成一次请求；刷新结果按合并语义返回，失败不误标账号。API Key 不续期。
- 额度读取遇到 401 会尝试续期一次并重放；续期失败时保留登录状态并按上游提示报告原因。登录失效的 401 通过 `X-Magpie-Sign-In` 头通知宿主。

## 额度

- OAuth 账号（浏览器 / 桌面）读取 `/billing/meter/get-user-resource-summary` 与套餐明细：显示套餐积分 `Credits`、额外积分 `Extra credits`（set aside，仅展示不计入路由占比）、预付积分 `Prepaid credits`；带套餐周期 `resetsAt` 与最早到期批次 `runsOutAt` / `runsOut`，路由优先花即将到期的积分。
- 企业账号的 summary 没有套餐时，读取 `/billing/meter/get-enterprise-user-usage` 企业 meter 并显示 `Credits` 窗口。
- 免费模型 / 免费窗口按 magpie 用量账本估算并标 set aside，只用于展示，不作为停止原因；真正拦截以厂商拒绝为准。各模型单独的免费窗口（国服实测窗口 / 国际服 `deepseek` 窗口）各自成卡。
- API Key 登录：查不到积分，卡片写明 `credits unknown with an API key`，不伪造 0。
- 读取失败保留登录态，不误标过期。

## 签到与插件选项

国服 `workbuddy` 有每日签到：北京日每账号一次；已签到幂等（`claimed` / `done`）；活动未开始 / 已结束 / 资格不符分别返回明确结果。API Key 账号不签到（上游客户端不支持）。国际服 `workbuddy-ai` 没有签到、成长中心与限时补偿，不向只在国内存在的端点发请求。

所有额外动作开关默认关闭。关闭时只做每日签到；打开后按配置执行：

| 选项 | 作用 | 默认 |
|---|---|---|
| `free_only` | 仅免费模型：只列出厂商声明免费的模型；其他模型的请求在插件内返回 404，不发上游、不消耗积分。只在夜间免费的模型按付费算 | 关 |
| `extended_catalog` | 增强模型目录：合并 scoped 主目录（`/console/enterprises/personal/models`）与 `/v3/config`，两边 id 取并集；scoped 元数据优先，config 补集并叠加促销 | 关 |
| `auto_compensation` | 仅国服。每日签到成功后查询限时补偿，未领取则领取一次；一次性奖励，不是每日任务 | 关 |
| `growth_center` | 仅国服。每日签到成功后在后台跑一轮成长中心：任务列表可领项、首只 Buddy、猫猫旅行、连登补签与兑换、成长抽奖、新手礼包、活动补偿；按北京自然日幂等。选项声明 `default: false`，只有显式为 `true` 才运行 | 关 |

- 成长中心默认关闭：没设置过时不启动；打开后抽奖、补签卡与兑换会消耗一次性权益；小程序族任务按 45 秒 + 0~10 秒抖动上报，上报后回读进度、达标才领；领奖扫尾覆盖未适配的新任务码。
- 邀请码模块（`src/invite.mjs`）未接入登录或签到；`src/rotation-captcha.mjs` 与 `src/vision-clock.mjs` 仅为模板遗留的通用工具模块，登录与签到路径都不引用它们，不代解验证码。
- 用户隐私：对话内容不落盘、不转发到第三方；登录凭据由 magpie 账号库管理，桌面登录文件只读；测试夹具只用假 token / 假域名。

## 安装与测试

```bash
magpie plugin add github:magpie-provider-Zey/magpie-workbuddy
magpie plugin login workbuddy
magpie plugin login workbuddy-ai
```

仓库是私有的，本机 git 需要具备对应 GitHub 授权，例如先执行 `gh auth login`。

安装后打开 **设置 → 供应商**，会看到两张独立的卡：**腾讯 WorkBuddy** 与 **国际版 WorkBuddy AI**。不要同时安装 `@magpie-community/opencode-workbuddy-auth`，两个包声明相同的 provider id，会争用模型列表与登录态。

```bash
npm test                            # Node 单元 / 契约测试：282 条
npm run test:community              # 社区兼容回归：318 条（bun:test）
node scripts/check.mjs              # 脚手架合规检查：46 项
node scripts/check-error-codes.mjs .   # 错误出口词表检查
node scripts/check-ua.mjs .         # 出站 UA 指纹检查
npm run doctor                      # 只读体检：69 项（不发网络、不打印凭据）
npm run probe                       # 只读探活计划；加 --run 才发 GET /v1/models（经 3426 shim，拒绝 3425）
npm run test:all                    # 依次运行 Node 282 + 社区 318
```

- `test:community` 在临时 HOME 中运行，不读取本机真实登录态；需要 Bun（magpie 自带的 Bun 在 `~/.cache/magpie/bun/<version>/`，也可用 `BUN=<path>` 指定）。
- `scripts/test-node.mjs` 单独跑 Node 282 条（`tests/*.test.mjs`，排除 `tests/community/`，含 `model-id-alias.test.mjs` 9 条）；社区 318 条来自 `magpie-community/plugins · packages/workbuddy` 0.2.20，合计 600 条通过。
- `npm run check:ua` 与 `npm run check:errors` 为对应检查的别名。
- CI 在 `.github/workflows/test.yml`：语法检查、`node scripts/check.mjs`、`npm test`（282），以及用 Bun 跑 `npm run test:community`（318）。

## 目录结构

```text
index.mjs                    双区入口：WorkBuddyAuthPlugin / WorkBuddyAIAuthPlugin
src/sites.mjs                站点适配表：端点、客户端指纹、静态模型、按 provider 的公开模型 id 映射、Messages / 签到 / 补偿开关、指纹注释
src/workbuddy/runtime.mjs    共享协议核心：登录 / 续期、目录、Chat/Messages 转发、额度、签到、错误与冷却接线
src/workbuddy/growth.mjs     成长中心一轮执行（默认关闭，显式开启才跑）
src/workbuddy/events.mjs     成长中心事件形状与任务判据
src/workbuddy/bonus.mjs      限时补偿协议（查询 / 领取）
src/echo-model.mjs           成功响应 model 统一写回公开 id 与 reasoning 双写（JSON / SSE 共用）
src/sse-stream.mjs           事件级 SSE 转换、CRLF/空行/多行 data 保留、[DONE] 补齐 / 停读、首包 / 空闲超时
src/errors.mjs               错误分类（429 / 403 三类 / 402 / 404 / 5xx / Timeout / Abort）、中文 hint、Retry-After
src/redact.mjs               错误 / 日志 / 响应摘要凭据脱敏
src/request-gate.mjs         按账号请求节流、429 冷却与 403 风控指数退避
src/catalog-cache.mjs        模型目录 TTL + single-flight + last-good（失败不缓存）
src/model-context.mjs        从 magpie 模型库查上下文（TTL + last-good，读失败不缓存）
src/workbuddy-icon.mjs       WorkBuddy 官方应用图标 data URI 与来源说明
src/openai-sse.mjs           模板带入的 OpenAI SSE 解析 / 折叠原语（foldOpenAI 双写 reasoning）
src/chat.mjs                 模板带入的单发转 SSE 原语（singleShotToSSE 双写 reasoning）
src/api.mjs / src/models.mjs / src/quota.mjs / src/context.mjs  模板带入的通用请求、模型与额度辅助
src/account-name.mjs / src/request-rewrite.mjs / src/tool-schema.mjs  账号名、请求改写与工具 schema 工具
src/refresh-lock.mjs / src/usage-cache.mjs / src/store.mjs  刷新单飞、额度缓存、可删缓存
src/oauth-pkce.mjs / src/browser-login.mjs / src/desktop-import.mjs / src/local-browser.mjs  通用登录辅助
src/invite.mjs / src/rotation-captcha.mjs / src/vision-clock.mjs / src/tempmail-client.mjs  模板遗留通用模块（未接入双区登录或签到）
scripts/doctor.mjs           只读体检（69 项；不发网络、不打印凭据）
scripts/probe-live.mjs       只读探活（默认打印计划；--run 只发 GET /v1/models，经 3426，拒绝直连 3425）
docs/ARCHITECTURE.md         共享核心与双区适配器边界
docs/COMMUNITY-MATRIX.md     与 magpie-community/plugins 的功能对照（兼容 / 超越 / 未接入）
docs/SOURCES.md              协议来源与版本
tests/                       Node 单元 / 契约测试（282 条）
tests/community/             社区 WorkBuddy 0.2.20 兼容回归（318 条，bun:test）
assets/icon.png              WorkBuddy 官方应用图标（README 展示）
.github/workflows/test.yml   CI：语法检查、check.mjs、Node 测试、社区回归（Bun）
```

- 协议核心来自 [`magpie-community/plugins · packages/workbuddy`](https://github.com/magpie-community/plugins/tree/main/packages/workbuddy)（MIT）0.2.20；318 条回归测试作为兼容基线保留（2026-12-17 本地打磨把 `tests/community/filtered.test.mjs` 一条「成功流逐字节相等」断言适配为逐帧字段比对并显式断言 `reasoning` 双写；第四轮按公开模型 id 更新 `deepseek-flash` / `efforts` / `freewindow` / `usage` 四个文件共 6 条断言，其余 312 条原样）。
- Jet Hub 的 WorkBuddy 实现用于补充 scoped 双目录、限时补偿与认证超时等结论；客户端请求头仍采用社区 WorkBuddy 的指纹。完整功能对照、超越项与未接入项见 [docs/COMMUNITY-MATRIX.md](./docs/COMMUNITY-MATRIX.md)；共享与独立边界见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)；协议来源与版本见 [docs/SOURCES.md](./docs/SOURCES.md)。

## 已知限制

- 没有在本环境用真实 WorkBuddy 账号做在线端到端测试；离线契约、社区回归与打包已验证。上游接口变更时以实际返回为准。
- 国际服 `workbuddy-ai` 没有 Claude Messages 路由，也没有签到、成长中心与限时补偿；这不是插件遗漏。
- API Key 的额度不可查询；桌面登录 5.6+ 的加密登录态不可导入。
- 实时目录 21 / 31 条为 2026-12-17 登录态观测，随账号与上游上下架变化；静态兜底表 15 / 16 条只在未登录或接口失败时生效。`docs/COMMUNITY-MATRIX.md` 中的 Node 测试条数写于早期轮次（173 条），当前为 282 条。
- 2026-12-17 指纹只覆盖 `workbuddy/deepseek-v4.1-flash` 与 `workbuddy-ai/deepseek-v4.1-flash`（判 1214）；`workbuddy-ai/deepseek-v4.1-flash-1214-sg`（上游 id `deepseek-v4.1-flash-sg`）当轮不在指纹名单，仍**待查**，未做版本确认。
- 第四轮公开模型 id 与回显归一用离线夹具验证；未重启网关、未 `magpie plugin off/on`、未发真实上游请求，桌面 UI 显示名目检待验收。
- 新增的 429 冷却、403 三类、首包 / 空闲超时、请求节流与目录 last-good 都用离线夹具验证；真实上游的长流超时、HTTP 日期形式的 `Retry-After`、目录抖动恢复与 1 天真实冷却尚未在真机触发。
- 成长中心默认关闭；开启后的抽奖、补签卡、兑换与礼包按上游北京自然日幂等规则执行，真实账号收益未在本轮复测。
- 限时补偿是一次性活动，活动结束后接口返回未开始 / 已结束，插件不会重试轰炸；国服签到与补偿受上游活动规则约束，插件只如实报告，不绕过风控。
- `rotation-captcha.mjs` / `vision-clock.mjs` 作为通用工具保留但没有接入本插件登录或签到；本插件不自动解验证码。

## 许可与来源

MIT，见 [LICENSE](./LICENSE)；修改与参考来源见 [NOTICE.md](./NOTICE.md)；变更记录见 [CHANGELOG.md](./CHANGELOG.md)。
