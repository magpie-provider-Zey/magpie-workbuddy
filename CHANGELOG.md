# CHANGELOG

## 0.1.8-local.20261226-window-limit-cooldown — 2026-12-26 模型免费额度用完的 429 不再冻结整个账号

- **问题**：WorkBuddy 的免费模型额度用完回 429（`usage exceeds frequency limit … reset at …` / `使用量已超出频率限制 … 切换其他模型`），旧判定落到 `rate_limit` 并调用 `gate.noteRateLimit(accountKey)`，把整个账号冷却默认 60 秒；国际版 deepseek 429 后马上请求 kimi-k3.2-flash / hy4.1-flash 都被本地 429 冷却挡住（「账号处于限流冷却，请 50/35 秒后再试」），与厂商文案「可切换其他模型继续使用」相反。
- **改动**：`src/errors.mjs` 新增 `WINDOW_PATTERN` 与 `HINTS.window_limit`，429 先判 `window_limit`（`cooldown: false`，code 仍 `rate_limited`、type `insufficient_quota`）；`classifyResponse` 不对其记账号冷却，其他模型照常发上游。
- **测试**：`tests/errors.test.mjs` 新增两区文案的分类断言（`window_limit`、`cooldown: false`）与「第一次 429 后另一模型仍 200、上游收到 2 次」loader 测试；hint 词表断言加 `window_limit`。
- **文档**：README「错误、冷却与节流」、ERROR-CODES 429 行与 `rate_limited` 行、NOTICE 第十轮。
- **验证**：真实上游经插件 loader（stream）实测：`deepseek-v4.1-flash-1214` 回 429，`x-workbuddy-error-kind: window_limit`，正文带新提示「该模型的免费额度已用完（429）…不做账号级冷却」；同一 loader 紧接着 `kimi-k3.2-flash` 回 200。经 3426 网关的复测因 magpie 网关自身对已用完窗口做「到重置前不再问」缓存，未在网关层复现。

## 0.1.8-local.20261226-free-quota-ui — 2026-12-26 免费额度窗口样式统一与国际服 50M 上限修正

- **上限来源核查**：`100,000,000` 不是厂商给的数字——两区目录只有免费↔付费配对（`ModelRateLimitCap.lines`）和「免费额度用完」提示，没有数额；成功响应的 `usage.quota` 只有 `percent` / `reset_at`。旧插件按历史 429 估算写入 `FREE_WINDOW_AI.cap = 1e8`。2026-12-26 复查本机用量账本：国际服 `deepseek-v4.1-flash` 五个窗口的首次 429 都落在窗口内累计 49.72M / 50.13M / 50.25M / 49.75M / 50.09M token（12-20～12-26）→ 实际上限约 50M，`cap` 改为 `5e7`（`short` 改 `50M`）；国服 `2e8` 保持（2026-11-02 实测，近期无国服 429 可复核）。
- **窗口样式统一**：所有免费窗口改名 `免费额度 · <模型显示名>`（`DeepSeek V4.1 Flash 1214`、`Kimi K3.2 Flash`、`Hy4.1 flash`；显示名从目录缓存取，目录里的连字符写法按宿主列表改成空格，取不到回退站点映射名或模型 id）；`usage()` 组装卡片时不再带 `amount` / `limit` / `unit` / `display`，只留 `used`（百分比）、`resetsAt`、`span`、`models`、`aside`/`refused`，宿主不再把旧估算画成 `0 / 100,000,000 token` 这种行；`usage.quota` 窗口同步去掉 `display`。
- **测试与文档**：`tests/community/freewindow.test.mjs` 按 50M 上限更新断言；`tests/community/usage.test.mjs`、`tests/free-quota-20261226.test.mjs` 更新窗口名与字段；README「额度」、NOTICE 第九轮同步。
- **未验证**：GUI 卡片目视确认待重载后由 Zey 看；国服 200M 无近期 429 样本复核。

## 0.1.8-local.20261226-free-quota — 2026-12-26 免费模型独立限额进卡片

- **2026-12-26 实查两区目录**：两区 `/v3/config` 对比 2026-12-24 快照无新增模型；免费（`x0.00`）为国际版 `hy4.1-flash`（新标）、`kimi-k3.2-flash`、`deepseek-v4.1-flash`（公开 id `deepseek-v4.1-flash-1214`），国服 `hy4.1-flash`（新标）与 `deepseek-v4.1-flash`；`quick-answer` 不在 cli 列表。国服 `kimi-k3.2-flash` 是付费（`x0.10`）。
- **限额来源**：两区目录 `ModelRateLimitCap.lines` 列免费↔付费配对（`hy4.1-flash`↔`hy4.1-flash-paid`、`kimi-k3.2-flash`↔`kimi-k3.2-flash-paid`、`deepseek-v4.1-flash`↔`deepseek-v4.1-flash-sg`），无显式 cap 数字；每次成功 chat 的最终 `usage` 帧带 `usage.quota = { model, percent, reset_at, shared_models }`——免费模型 `shared_models` 为 `[]`，是该模型自己的约 24h 窗口（实测 `percent: 0`）；付费配对模型 `shared_models` 列二十多个付费模型，是账号级共享积分额度（对应 `Credits`）。
- **采集与状态**：`src/echo-model.mjs` 的 `rewritePayload` 支持 `onUsage` 回调（SSE 每帧与 JSON 响应解析后触发，即使 model 未改动），`normalizeSuccessResponse` 透传 `onUsage`；`src/workbuddy/runtime.mjs` 新增 `recordFreeQuota` / `readFreeQuota` / `writeFreeQuota` / `freeQuotaWindow` / `freeQuotaWindows`，只记 `shared_models` 为空数组且未过期的免费模型，按账号键存 `~/.cache/magpie/workbuddy-free-quota-<site>.json`（0o600，失败静默），loader 成功路径接上 `onUsage`。
- **卡片窗口**：`usage()` 在账本估算窗口之后追加每个免费模型的只展示窗口 `<raw model> free quota`（`used` = 厂商 `percent`，`resetsAt` = `reset_at`，`span` 86400，`models` 含 raw id 与公开 id，`aside: true`）；账本窗口已覆盖同一模型（含公开 id 别名）时不重复出窗。
- **测试**：新增 `tests/free-quota-20261226.test.mjs` 4 项（采集边界、窗口与去重、`onUsage` 在未改写时也触发且不改返回语义、loader 端到端落盘）；Node 304 通过 / 0 失败。
- **文档**：README「额度」段、NOTICE 第八轮记录。
- **未验证**：卡片 tooltip 实际显示待重载后目检；`hy4.1-flash` 的 `percent` 实测只有 0，非 0 百分比由离线测试覆盖。

## 0.1.8-local.20261224-id-audit — 2026-12-24 能力位纠偏与报错带模型 id

- **排查结论（模型 id 映射）**：两区公开 id 与发往上游的 id 映射正确（`deepseek-v4.1-flash-1214` → 上游 `deepseek-v4.1-flash`，`deepseek-v4.1-flash-1214-sg` → `deepseek-v4.1-flash-sg`）；2026-12-24 实发上游 raw id 200、带 1214 后缀 id 上游 11102 service info not found，上游对未知 id 不静默回落。
- **过时能力位 1：`workbuddy-ai` 的 `noImages: /^glm-/`**（2026-10-13 旧探测「AI GLM 不收图」）。2026-12-24 实发两区 `glm-5.3` / `glm-5.4` / `glm-5.3-flash` / `glm-5.2` 都能读出测试图里的文字，`/v3/config` 标 `supportsImages: true`；移除该黑名单，图片能力按实时字段。
- **过时能力位 2：hy4 家族缺 `none` 档**。实时目录 `hy4.1-flash` / `hy4.1-flash-paid` / `hy4std` / `hy4flash` / `hy4flash-free`（两区）标 `onlyReasoning: true`、`canDisableThinking: false`、`supportedEfforts: ["high"]`，但 2026-12-24 实发 `reasoning_effort: "none"` 0 reasoning chars / 0 reasoning tokens（`high` 41–1096 chars）；`OFF_TAKEN` 扩到该 5 个 id，efforts 列出 `none, high`。对照 `kimi-k2.8-preview` / `kimi-k3-1` / `kimi-k3.2-flash` / `glm-5.3` / `glm-5.4` 用 `none` 仍输出思考，不列 `none`。
- **上游报错带模型归属**：`src/errors.mjs` 新增 `ERROR_MODEL_HEADER = "x-magpie-error-model"` 与 `withErrorModel`；`classifyResponse` 新增 `model` 参数，非 2xx 响应带实际发往上游的 id 头，JSON 错误体补顶层 `model` 与 `error.model`（上游已有不动）；`cooldownResponse` / `timeoutResponse` / `abortResponse` / `streamErrorFrame` / `normalizeSuccessResponse` 的错误帧同样带模型 id；`notFree` / `notAvailable` 与 loader 的 400 原样路径只加头不改正文（`prompt is too long` 与 `explained` 逐字保留）。
- **静态兜底表**：`hy3-x` / `hy4-preview-f`（国服）、`deep-model` / `hy3`（国际）当前账号实发 11102 service info not found；`hy3`（国服）与 `primary-model` / `gpt-5.5` / `gpt-5.4` / `gpt-5.3-codex` / `gemini-3.1-pro` / `gemini-3.5-flash`（国际）是 11158 账号类型限制。只有单账号证据、且静态表只在未登录 / 目录失败时生效，本轮未删表，留作记录。
- **测试**：新增 `tests/id-audit-20261224.test.mjs` 7 项（429/404/403 归属与公开 id→raw id、400 正文逐字、本地禁用 404 归属、`withErrorModel` 边界、流内超时帧、hy4 none 档、noImages 已移除）；`tests/model-id-alias.test.mjs` 加 OFF_TAKEN 断言；`tests/community/usage.test.mjs`、`tests/community/declared-images.test.mjs` 改为按实时 supportsImages。Node 300 通过 / 0 失败；社区 318 通过 / 0 失败；check 46 通过；doctor 73 通过；check-ua / check-error-codes 失败 0。
- **文档**：README（报错归属、能力位与思考档、版本说明）、ERROR-CODES（报错归属约定）、docs/ARCHITECTURE（图片黑名单行）、NOTICE。
- **未验证**：经 3426 实发的 4xx 看不到插件自己的 `x-magpie-error-model`（宿主重包；离线测试覆盖）；AI `deepseek-v4.1-flash` 免费模型 `none` 档因账号限流未实发；未逐一实发其余静态模型。

## 0.1.8-local.20261223-refresh-lock-cache — 2026-12-23 续期锁 / 秒级时间戳 / 免费模型回退

- **秒级时间戳归一**：`src/workbuddy/runtime.mjs` 新增 `atMs`；`merge`（登录 / 续期给的 `expiresAt`、`refreshExpiresAt`）与 `readDesktop`（桌面登录文件里同名字段）遇到 `< 1e12` 的秒级值按 ×1000 读成毫秒，毫秒级保持原样，缺失或不可读按 0 走 `expiresIn` / `refreshExpiresIn` 旧路。
- **spareFree 用缓存并失败回退**：`spareFree` 优先用插件目录缓存（`catalogCache.peek`）里账号已有的模型列表，不额外请求 `/v3/config`；缓存没有时读一次该实例的目录缓存（`listed`），读不到时回退该账号上次读到的免费模型 id 表（`lastFree`），短暂 `/v3/config` 失败不把免费模型算成计费；读到没有免费模型的列表会清掉旧表。`usage()` 的两处 `notModels` 都走这个入口。
- **续期接 `client.auth.lock`**：`renew` 在宿主提供 `client.auth.lock` 时先拿宿主的账号续期锁（再进进程内单飞 `renewOnce`），与 qoder 的安全顺序一致，宿主持锁调 `auth.refresh` 时不会和先到、等锁的请求互相死等；锁回调里拿到当前存储的登录态：同账号、过期更晚的登录态（别的进程已轮换）直接采用并记入回放表，不花一次性 refresh token，过期更早的旧记录或同 token 不反向采用；锁执行前就失败时不续期、保留登录态（`fresh` 有旧 access token 时继续用，`auth.refresh` 抛出带 `renewal lock not taken` 的文案且不标 `expired`），锁的 `fn` 没跑（旧 magpie 的空壳 lock）或无 `lock` 的宿主（OpenCode）仍走进程内单飞旧路。`refreshed` / `reissued` / `fresh` 透传 `client`。
- **测试**：新增 `tests/runtime-refresh-catalog.test.mjs` 11 项（秒级 / 毫秒级时间戳、桌面登录文件秒级时间戳、spareFree 缓存命中、失败回退与清旧表、使用缓存不重复请求 `/v3/config`、持锁采用另一进程结果、锁失败不调上游、`auth.refresh` 锁失败文案、无 lock 与空壳 lock 旧路、`heldNewer` 仅采用更晚过期、持锁调 `auth.refresh` 时等锁请求不死等）。
- **文档**：README「登录与续期」「额度」补上述行为说明。
- **版本**：延续本仓库做法，`package.json` 版本保持 `0.1.8`，仅新增本节标题。
- **未验证**：未发真实上游请求；真实多宿主并发续期与宿主 `auth.lock` 卡死场景未在实机复现。

## 0.1.8-local.20261221-expiring-per-window — 2026-12-21 到期提示按窗口归属

- **问题**：套餐行 `Credits` 显示 `500 / 500`、剩余 100%，提示却写「100 积分 过期于 2026/12/22 11:22:48」——该到期实际属于额外积分 `Extra credits`。旧实现为了让 pace 路由看到到期，把额外积分的到期复制到了 `Credits`。
- **改动**：`src/workbuddy/runtime.mjs` 的 `usage()` 把 `runsOutOf` 按归属分给各自窗口：`Credits` 只取套餐积分包（`planCodes`），`Extra credits` 只取其余积分包；`listedExtra` 路径不再把额外积分到期合并进 `Credits`。`Credits` 的套餐周期 `resetsAt` 与 `Cycle` 逻辑不变。
- **取舍**：`Extra credits` 是 set aside 窗口，宿主路由跳过它；移除复制后 pace 路由不再从 `Credits` 读到额外积分的到期（此前那是为路由加的借道）。
- **文档**：README「额度」段改为说明到期按窗口归属，两个窗口互不复制。
- **测试**：Node 282 通过 / 0 失败；社区兼容回归 318 通过 / 0 失败；`npm run check` 46 项通过 / 0 失败；doctor 73 通过 / 0 失败；`check-ua` 与 `check-error-codes` 失败 0。
- **未验证**：未发真实上游请求；卡片 tooltip 的实际显示待重载后目检。

## 0.1.8-local.20261219-flash-1214 — 2026-12-19 免费版 id 对齐 1214（双区）

- **公开 id**：`workbuddy`（国服）与 `workbuddy-ai`（国际）的免费模型 `deepseek-v4.1-flash` 对外公开为 `deepseek-v4.1-flash-1214`，显示名 `DeepSeek V4.1 Flash 1214`；`apiId` / `api.id` 仍为上游原始 `deepseek-v4.1-flash`，旧 id 保留为请求别名，转发时映射回上游原始 id；与 2026-12-17 指纹判定的 1214 版本对齐。
- **回显与窗口**：按请求公开 id 归一 2xx JSON / SSE 回显（旧 id 或上游原始 id 请求都回写 `deepseek-v4.1-flash-1214`）；`OFF_TAKEN`、`FREE_WINDOW_AI` 与 `CN_ESTIMATED_WINDOWS` 的别名同步加入 `deepseek-v4.1-flash-1214`，额度窗口与 `free_only` 判定覆盖新旧 id。国际区付费 id `deepseek-v4.1-flash-1214-sg` 保持不变。
- **文档与检查**：README 模型表与 id 对照表、`scripts/doctor.mjs` 静态表与映射断言同步；`tests/echo-sse`、`model-catalog-rules`、`model-id-alias`、社区 `deepseek-flash` / `filtered` / `freewindow` / `usage` 更新断言。
- **测试**：Node 282 通过 / 0 失败；社区兼容回归 318 通过 / 0 失败；`npm run check` 46 项通过 / 0 失败；doctor 73 通过 / 0 失败；`check-ua` 与 `check-error-codes` 失败 0。
- **未验证**：未发真实上游请求；真实聊天回显与 3426 目录待重载后核对。

## 0.1.8-local.20261218-catalog-r5 — 2026-12-18 第五轮定点修复（回退 / 本地拦截 / 大首帧嗅探）

- **显式禁用/不可用不再因回退重新列出**：`liveModels` 回退链保留显式可用性过滤（`disabled` / `enabled:false` / `available:false` / `visible:false` / `show:false` / `presentation.*` / `access:false` / `status` / `availability` / `accessStatus` / `tags` 不可用标记等），只放宽账号/token 套餐 `allowlist` 与 `requiredPlan` 门槛；全部显式禁用时按空目录失败。静态兜底同样剔除显式不可用条目，全过滤时返回空表而非原表（套餐门槛在静态兜底可放宽）。更新 `tests/model-catalog-rules.test.mjs` 中把回退保留禁用项写成预期的旧断言。
- **loader 本地拦截**：账号目录（含公开 id 与上游 `apiId`）中显式禁用/不可用的模型在 loader 直接返回 404 `model_not_found`，不调用上游 chat；新增 `disabled:true` / `status:unavailable` / `tags:["vip"]` 且 `chatCalls=0` 回归；冷缓存、静态已知模型且客户端自带 effort 的普通聊天也先读一次目录，已 abort 的请求不再发任何网络。目录读取失败时不因目录故障拦聊天；native Messages 保持不冷读目录的契约（已缓存目录仍参与拦截）。
- **缺 content-type 的大首帧 SSE**：`sniffBodyKind` 遇到未闭合的 JSON `data:` 首帧时继续读到事件闭合或 64 KiB 硬上限，不再因 1024 字符嗅探上限或 16 块上限把大首帧误判为纯文本；补 1500+ 字符首帧分两块及 20 字节分块（>16 块）回归。
- **静态回退过滤 live 禁用集合**：`provider.models` 拿不到可用 live 模型时，静态兜底按 live `blocked` 集合过滤公开 id/上游 apiId/raw id，不再把显式禁用模型从静态表重新列出。
- **测试**：Node 282 通过 / 0 失败；社区兼容回归 318 通过 / 0 失败；`npm run check` 46 项通过 / 0 失败。
- **未验证**：未重启网关、未 `magpie plugin off/on`、未同步已安装目录、未发真实上游请求。

## 0.1.8-local.20261218-catalog-fix — 2026-12-18 第四轮定点修复（SSE 判定 / tags 数组 / 回退清理）

- **SSE 判定收紧**：`echo-model.mjs` 的 `bodyKindOf` 只有在 `data:` 负载是完整可解析 JSON 或 `data: [DONE]` 时才判为 SSE；缺 `content-type` 或 `text/plain` 时，以 `:` 或 `data: note` 开头的普通文本不再误判 SSE、不追加 `[DONE]`，原样返回；补 `tests/echo-sse.test.mjs` 回归。
- **上游 tags 数组合并**：`upstreamTagOf` 同时读取 `tags` 数组与 `tag`，把非上下文 tag（如 `craft`、`限时免费`）合并进模型 tag；上下文数字 tag 与 `vip` 等不可用标记跳过；沿用 `modelTagOf` / `clipModelTag` 的 ≤16 字上限与 code point 截断，代理对安全。`hy3`（192K + `tags: ["craft"]`）→ `192K · craft`，`glm-5.2`（1M + `tags: ["craft"]`）→ `craft`；更新 `tests/model-catalog-rules.test.mjs` 与 README。
- **回退链清理**：`liveModels` 去掉与 `build(rawChatIds, false)` 完全等价的重复 `build(chatIdsOf(rawIds), false)` 兜底并注明等价语义；`a/b` 全禁用回退行为在第四轮保持不变（第五轮已改为只放宽账号/套餐门槛，不再重新列出显式禁用项）。
- **测试**：Node 277 通过 / 0 失败；`npm run check` 46 项通过 / 0 失败。

## 0.1.8-local.20261218-catalog — 2026-12-18 上下文 / Tag / 可用性过滤与回显归一

**按审计结果修复模型目录与成功响应回显**

- **上下文与 tag**：真实上下文 ≥ 1,000,000 统一写 `limit.context = 1,000,000`（前端显示 `1M`，不再因 `1,048,576` 显示 `1.0M`）；不足 1M 保留真实值并写模型 `tag = Math.round(context/1000)+"K"`（如 `960K`、`400K`、`272K`、`116K`、`40K`）；上游已有 tag 合并为 `K · 原tag`（紧凑形式 `K·原tag`，总长 ≤ 16 字）；1M 模型不加 K tag，仅保留上游非空 tag；上下文缺失不写 `limit.context` 与上下文 tag；`limit.output` 仅在有限正数时写，去掉 `output: 0` / `context: 0` 占位与 `output: 64_000` 猜测。接入 `configModels` / `liveModels` / `modelOf` / `defaultEntry` / `staticModels`。
- **显示名**：统一校验显示名的字母数字串包含公开模型 id 的字母数字串（前端 `rawId` 规则）；静态表修正 `hy4-preview-f`、`kimi-k3-1`、`default-model`、`fast-model`、`balanced-model`、`primary-model`、`deep-model`，实时上游缺 id 的名字自动补后缀或 `(id)`。
- **账号可用性过滤**：新增 `isModelAvailable`，按上游明确字段过滤 `disabled` / `enabled:false` / `available:false` / `visible:false` / `show:false` / `presentation.visible:false` / `access:false` / `status` / `availability` / `accessStatus` 任一不可用、`tags` 中按整词边界匹配的 `vip` / `lock` / `locked` / `pay` / `paid` / `premium` / `disabled` / `unavailable`（不误删 `block-context`、`prepaid`、`unlocked`）、`requiredPlan` 类套餐字段（只认账户套餐覆盖需求的方向：`Pro Max` 满足 `Pro`，`Pro` 不满足 `Pro Max`）与目录页可用模型白名单；默认路径与增强路径都生效；过滤结果为空时回退未过滤原目录（候选→原始目录；rawIds 兜底仍经过 isChatLike 非 chat 过滤，不列出 text-to-image；第五轮已改为只放宽账号/套餐门槛，不再重新列出显式禁用/不可用项），静态 `provider.models` 也剔除明确不可用条目并在全过滤时回退原表（第五轮改为：静态全过滤返回空表）。无法获知权限字段时不凭猜测删模型。
- **回显归一**：`servedEchoModelFor` / `rewritePayload` / `rewriteSseEvent` / `normalizeSuccessResponse` 改为把响应 `model` 统一写回请求的裸公开 id（`canonicalModelIdOf` 对未映射 id 也剥掉 provider 前缀）；loader 对字符串 / bytes / native Messages 都提取并归一 `requestedModel`；流式每帧（含 usage 帧）、非流式 JSON、Anthropic `message_start.message.model` 全部改写；响应缺 `content-type` 或 `text/plain` 时先嗅探 JSON / SSE，嗅探与 JSON 主体读取受首包 / 空闲超时约束（超时返回 504 错误帧）；保留 reasoning 双写、SSE 结构与超时逻辑。
- **测试**：Node 249 → 271（新增 `tests/model-catalog-rules.test.mjs` 与第二轮复核回归；更新 `echo-sse`、`model-id-alias` 的回显断言；社区 `deepseek-flash` 的 1048576 断言改为 1,000,000 + 960K tag）；社区兼容回归 318 条全部通过。
- **文档**：README 更新回显与模型目录规则；CHANGELOG 新增本节；版本号保持 `0.1.8`。
- **未验证**：未重启网关、未 `magpie plugin off/on`、未发真实上游请求、未同步已安装目录；上游是否提供 `availableModels` / `requiredPlan` 等字段待真机会话核对。

## 0.1.8-local.20261217-id — 2026-12-17 模型 id 清理（第四轮）

**公开模型 id 清理（UI 显示名对齐 marvis / bohr）与回显归一**

- **公开模型 id**：`workbuddy-ai` 的 `deepseek-v4.1-flash-sg` 对外公开成 `deepseek-v4.1-flash-1214-sg`，显示名 `DeepSeek V4.1 Flash 1214 (SG)`（显示名包含 id 的字母数字串，与 `deepseek-v4.1-flash` 不再重名）；上游请求仍发 `deepseek-v4.1-flash-sg`（`apiId` / `api.id`），旧 id 仍作请求别名、不列在模型表里。国服 `workbuddy` 与两区 `deepseek-v4.1-flash` 保持原样。
- **同步位置**：`src/sites.mjs` 按 provider 的 `modelIds` 映射与 `publicModelOf` / `canonicalModelIdOf` / `upstreamModelIdOf` 助手；`src/workbuddy/runtime.mjs` 的 `liveModels` / `configModels` / `modelOf`（保留 `apiId`）、loader 出站模型改写（公开 id / 旧别名 / magpie 传入的 `api.id` → 上游 id）与回声（写回公开 id）、`OFF_TAKEN`、`FREE_WINDOW_AI` 限量表（aliases 含新公开 id 与旧 id）、`free_only` 与默认 effort 匹配；`src/echo-model.mjs` 等价回声与显示名标签（映射显示名与旧显示名按 provider 覆盖共享表）；`scripts/doctor.mjs` 新增映射与限量表自检（58 → 63 项）。
- **元数据**：上下文 1,000,000、输出 128,000、倍率 x0.03、非免费、图片 / 工具能力、effort `none, low, high, max`（默认 high）全部保留。
- **测试**：Node 240 → 249（新增 `tests/model-id-alias.test.mjs` 9 条）；社区兼容回归 318 条全部通过（`deepseek-flash` / `efforts` / `freewindow` / `usage` 共 6 条按新公开 id 更新断言并加 `apiId` / 显示名校验，其余 312 条原样）。
- **文档**：README 增模型 id 对照表、回显说明与已知限制；NOTICE 增第四轮来源与改动；CHANGELOG 新增本节；仓库版本保持 `0.1.8` 语义化版本号。
- **未验证**：未重启网关、未 `magpie plugin off/on`、未发真实上游请求；桌面 UI 显示名目检待验收；上游 `deepseek-v4.1-flash-sg` 版本指纹仍待查。

## 0.1.8-local.20261217-r4 — 2026-12-17 文档统一（bohr 风格）

改了什么：

- README 按 bohr 风格重写：居中图标头、徽章、双区通道表、双区实时模型目录（`workbuddy` 21 条 / `workbuddy-ai` 31 条）与静态兜底（15 / 16 条）、登录与续期、额度、签到与插件选项（默认安全）、环境变量、安装与测试、目录结构、已知限制与许可来源；保留 `docs/COMMUNITY-MATRIX.md`、`docs/ARCHITECTURE.md`、`docs/SOURCES.md` 引用。
- NOTICE 按 bohr 风格重写：合并基线与本地打磨记录、第三方来源与官方图标说明；去掉本机路径；补第四轮文档统一说明。
- CHANGELOG 改用 bohr 风格标题并新增本节；历史版本条目保留。
- 新增 `assets/icon.png`（由 `src/workbuddy-icon.mjs` 内嵌图标解码，256×256，sha256 `f101c1e7…85758`）、`.gitattributes`（LF + PNG 二进制）与 `.github/workflows/test.yml`（语法检查、`scripts/check.mjs`、`npm test`、社区回归需 Bun 并自动安装）。
- `package.json` 元数据：`repository` / `homepage` / `bugs` 指向 `https://github.com/magpie-provider-Zey/magpie-workbuddy`，补 `author`，`files` 加入 `assets`；版本、模型 id、`magpie` 元数据与脚本不变。
- 不改插件代码与测试语义；不改已安装插件目录；不改补丁集；不执行 git commit/push。

怎么验证：

- `node scripts/test-node.mjs`：240 通过 / 0 失败，exit 0。
- `node scripts/test-community.mjs`：318 通过 / 0 失败，exit 0。
- `node scripts/check.mjs`：46/46 通过，exit 0；`node scripts/check-error-codes.mjs .` 0 失败；`node scripts/check-ua.mjs .` 0 失败；`node scripts/doctor.mjs`：58/58 通过。
- 文档检查：README / NOTICE / CHANGELOG 相对链接可达，`doctor` 所需的指纹说明仍在，无真实凭据、账号或本机路径。

## 0.1.8-local — 2026-12-17

**第三轮本地打磨（对齐 marvis / bohr 标杆；模型 id 与显示名不改，显示名归 settings 管）**

- **回显与 SSE**：新增 `src/echo-model.mjs` 与 `src/sse-stream.mjs`。成功响应的 `model` 只重写已知/等价回声（请求 id、大小写差异、provider 前缀、站点显示名、登记假标签），未知与其他真实模型透传；SSE 事件级转换跨 chunk 保留 LF/CRLF、空行、注释与多行 `data:`，缺 `data: [DONE]` 时补齐，收到 `[DONE]` 停读并取消上游；`reasoning_content` ↔ `reasoning` 在 JSON 与流式 delta/message 中双写；`openai-sse.mjs` 的 `foldOpenAI` 与 `chat.mjs` 的 `singleShotToSSE` 同步双写。
- **超时与韧性**：loader 增加首包超时（默认 60 秒，`WORKBUDDY_FIRST_PACKET_TIMEOUT_MS`）与流式空闲超时（默认 120 秒，`WORKBUDDY_STREAM_IDLE_TIMEOUT_MS`）；超时返回 504 / 流内错误帧并附中文 hint，客户端中止返回 499。
- **错误与脱敏**：新增 `src/redact.mjs` 与 `src/errors.mjs`；429 解析并透传 `Retry-After`（秒或 HTTP 日期）并按账号本地冷却；403 拆风控 / 内容过滤 / 权限三类（`X-WorkBuddy-Error-Kind` header + 中文 hint）；402 / 404 / 5xx / Timeout / Abort 给中文 hint；错误消息、刷新失败、额度摘要与成长日志全部经 `redactText` 脱敏；新增 `src/request-gate.mjs` 按账号节流（默认 100ms，可设 0 关闭）与风控指数退避。
- **目录与缓存**：新增 `src/catalog-cache.mjs`（TTL 60s + single-flight + last-good 5 分钟，失败不缓存）；`provider.models` 在非「仅免费模型」下失败回退 last-good，`FREE_ONLY` 路径禁用 stale 防止按旧价格放行付费模型；`model-context.mjs` 读坏 JSON/缺文件不再把空索引缓存 10 分钟，保留 last-good。缓存键改为账号身份 SHA-256 前缀，不存明文 API key。
- **安全默认**：成长中心（抽奖/补签/兑换/礼包）改为默认关闭，仅在选项显式为 true 时启动；限时补偿继续默认关闭；邀请码模块未接入登录；`rotation-captcha.mjs` / `vision-clock.mjs` 未接入任何登录/签到路径，不代解验证码；两区 `maxConcurrency` 保持 4。
- **指纹与文档**：按 2026-12-17 指纹核对记录——`workbuddy/deepseek-v4.1-flash` 与 `workbuddy-ai/deepseek-v4.1-flash` 判 1214，`workbuddy-ai/deepseek-v4.1-flash-sg` 待查；只在 `src/sites.mjs` 注释与 README 记录，模型 id 未改。README 补双区静态模型表、文件对照、选项/环境变量、测试命令与已知限制；NOTICE 记录本轮来源与改动；新增 `scripts/doctor.mjs`、`scripts/probe-live.mjs`（经 3426，只读）。
- **测试**：Node 测试 183 → 240 条全部通过（新增 `tests/redact.test.mjs`、`errors.test.mjs`、`echo-sse.test.mjs`、`request-gate.test.mjs`、`catalog-cache.test.mjs`、`security-defaults.test.mjs`、`doctor.test.mjs`）；社区兼容回归 318 条全部通过（`filtered.test.mjs` 一条成功流逐字节断言适配新增 `reasoning` 字段，其余 317 条原样）。
- **未验证**：未重启网关、未 `magpie plugin off/on`、未发真实上游请求；真实长流超时、HTTP 日期 `Retry-After`、目录抖动恢复与成长中心真实收益未在真机触发。

## 0.1.8 — 2026-11-04

**出站 UA 全部换成官方客户端 UA（同步脚手架 0.3.10 的坑表第 38 条）**

- 上游网关按 `<product>/<version>` 形态识别「第三方客户端」，命中即回
  `403 {"error_code":"TM.00000001","error_msg":"网络繁忙，请稍后重试"}`；而 magpie 给插件宿主
  的 UA 固定是 `magpie/<version>`，插件不显式覆盖就原样透传，同样命中
- 本仓库所有打上游的出站点改为显式带**官方客户端** UA；不再出现 `<包名>/<版本号>`、
  `node`、`Bun/…` 或截断的 Mozilla
- 新增 `scripts/check-ua.mjs`（`npm run check:ua`，0 = 合规）、`AGENTS.md` 坑表第 30 条、
  `CHECKLIST.md` 的 UA 勾选项

## 0.1.7 — 2026-11-04

- 「签到顺带跑成长中心」的说明补上默认口径：**没设置过时按开启处理**，关掉之后只签到。magpie 的选项声明没有「默认值」这个字段，所以默认开与否由插件读值的方式决定（`!== false`），而设置页只显示存过的那几个键；本机已把 `growth_center` 写进 `pluginOptions.workbuddy`，UI 现在显示开启。
- 没有行为改动，0.1.6 的逻辑原样保留。

## 0.1.6 — 2026-11-04

- 国服新增**成长中心全自动**：签到那次在后台跑一轮成长中心 —— 任务列表里的可领项、首只 Buddy、猫猫旅行、连登补签与兑换、成长抽奖、新手礼包、活动补偿。全部按北京自然日幂等（`~/.cache/magpie/workbuddy-growth-<id>.json` 记当天已上报次数与已补日期），重复触发只重新读一次列表；小程序族任务按 45 秒 + 0~10 秒抖动上报（连发会被上游回滚），上报后回读进度、达标才领。
- 新增 `src/workbuddy/events.mjs`（成长中心的客户端事件形状与任务判据，含 `specs` / `manualTasks`）与 `src/workbuddy/growth.mjs`（一轮的执行逻辑）；来源与许可见 `NOTICE.md`。
- 新增选项「签到顺带跑成长中心」，默认开；关掉后行为回到 0.1.5。国际服没有成长中心，不向只在国内存在的端点发请求。
- 不做页面、不做独立服务：magpie 每天对每个账号调一次 `auth.checkin`，正好是「看看今天有什么可做的」的节奏，插件在这个钩子里后台跑，跑完就停；后台一轮进行中时重复触发会直接跳过。

## 0.1.5 — 2026-11-04

- 插件卡与两个供应商卡改用 WorkBuddy 官方**应用图标**（官方 Windows 客户端安装包里的 256×256 圆角方形图标），取代 0.1.4 的站点 favicon。官网 favicon 那枚 SVG 里 `rect` 的 `rx="20"`（40 宽的一半）是正圆，放进 magpie 的圆角方框容器会缩成圆、四角全空；客户端安装包这枚是产品自己的圆角方形 mark，正好铺满那个框。
- 图标改为 PNG data URI 内嵌（`data:image/png;base64,...`，约 31 KB，远低于 1 MB 上限），仍然离线显示、不抓外部图片；`src/workbuddy-icon.mjs` 里留了安装包 URL 与 sha256，可逐字节复核。
- 本版本只改图标与其来源说明，协议、登录、账号、模型目录和额度行为与 0.1.4 相同。

## 0.1.4 — 2026-11-03

- 插件卡与两个供应商卡改用 WorkBuddy 官方绿色 Logo（来自 WorkBuddy 官方登录页 `assets/logo.svg`），不再使用自制 W 占位图标。
- 官方 Logo 作为 SVG data URI 内嵌在插件与两个 provider 的 `icon` 字段里，离线也能显示，不依赖运行时抓取外部图片。
- npm 安装改用官方包 `magpie-workbuddy`；需要跟随 GitHub 主分支更新的用户可改用 `github:MYCF711/magpie-workbuddy` 安装，两种方式共用同一套 provider id 与账号存储。
- 本版本只改图标与发布说明，协议、登录、账号和额度行为与 0.1.3 相同。

## 0.1.3 — 2026-11-03

- 说明书开头补充双供应商的设计与边界摘要，交付自评恢复到 65/65。
- 明确 `workbuddy` 与 `workbuddy-ai` 是同一插件包里的两个独立 exporter：两组 `auth`、两组账号、两份模型目录与两个图标，不会因为共享协议核心而互相覆盖。
- 重新核对共享/独立边界：登录、刷新、会话、错误、额度与目录解析共享；域名、产品码、登录平台、静态模型、Messages 路由、签到与补偿开关留在 `src/sites.mjs` 的站点适配器。
- 本版本只改文档与版本号，不改变 0.1.2 的协议行为；安装、升级和已保存的登录态不受影响。

## 0.1.2 — 2026-11-03

- 安装说明改为已发布的 GitHub / npm 命令，并补上仓库与 npm 页面链接。

## 0.1.1 — 2026-11-03

- 增强目录进一步过滤 agent 直接引用的图片/补全模型，只保留可对话行；默认关闭时的社区兼容目录不变。
- 修正 Jet Hub 来源说明里把客户端指纹归给上游的措辞。

## 0.1.0 — 2026-11-03

**首个完整版本：一个插件，两张供应商卡**

- 新增 `workbuddy`（腾讯 WorkBuddy 国服，`copilot.tencent.com`）与 `workbuddy-ai`（WorkBuddy AI 国际服，`www.workbuddy.ai`），登录态、模型、额度完全隔离。
- 三种登录：WorkBuddy 浏览器登录页轮询、读取桌面客户端登录态、站点 API Key；企业/团队账号自动带企业头。
- 完整兼容 `magpie-community/plugins` 的 WorkBuddy 0.2.20 行为：动态 `/v3/config`、Claude 走 Anthropic Messages、流式 reasoning/tool calls、图片与工具 schema 兼容、细粒度错误、免费模型过滤、免费额度账本、签到与额度卡片。
- 从 Jet Hub 接入增强模型目录：可选合并 scoped 主目录 `/console/enterprises/personal/models` 与 `/v3/config`，两边 id 取并集；scoped 元数据优先，config 补集并叠加促销。默认关闭时严格保持社区兼容的 cli 模型列表。
- 国服新增可选的「签到后自动领取限时补偿」，默认关闭；一次性奖励不会在用户不知情时被消耗。
- 双区各自独立图标；新增单包双 Provider 挂载测试、补偿协议测试，并原样引入社区 318 条回归测试。
