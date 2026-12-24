// WorkBuddy 双区站点适配表。
//
// 这里只放两区确实不同的值：provider id、端点、客户端指纹、登录平台、
// 静态模型快照、协议开关与图标。共享协议实现一律在 workbuddy/ 中，
// 不得在这里复制请求逻辑，也不得在共享逻辑里按 host 写分支。

import { WORKBUDDY_ICON } from "./workbuddy-icon.mjs"

const CN_MODELS = [
  ["auto", "Auto", 168000],
  ["hy4-preview-f", "Hy4-Preview-F", 1000000, ["high"]],
  ["hy3", "Hy3", 192000, ["low", "high"]],
  ["hy3-x", "Hy3-X", 192000, ["low", "high"]],
  // 2026-12-17 指纹（3489 模型实验室）：workbuddy/deepseek-v4.1-flash 判为 1214。
  // 2026-12-19 按版本对齐红线公开成 deepseek-v4.1-flash-1214（见 modelIds）；
  // 静态表仍写上游 raw id，configModels 负责换成公开 id/显示名。
  ["deepseek-v4.1-flash", "Deepseek-V4.1-Flash", 1000000, ["none", "low", "high", "max"]],
  ["glm-5.3", "GLM-5.3", 1000000, ["low", "high", "max"]],
  ["glm-5.3-flash", "GLM-5.3-Flash", 1000000, ["low", "high", "max"]],
  ["glm-5.2", "GLM-5.2", 1000000, ["high", "xhigh"]],
  ["glm-5.1", "GLM-5.1", 200000],
  ["glm-5v-turbo", "GLM-5v-Turbo", 200000],
  ["minimax-m3", "MiniMax-M3", 512000],
  ["kimi-k3-1", "Kimi-K3-1", 1000000, ["low", "high", "xhigh"]],
  ["kimi-k2.7", "Kimi-K2.7-Code", 256000],
  ["kimi-k2.6", "Kimi-K2.6", 256000],
  ["deepseek-v4-pro", "Deepseek-V4-Pro", 1000000, ["none", "high", "xhigh"]],
]

const AI_MODELS = [
  ["default-model", "Default Model", 176000],
  ["fast-model", "Fast Model", 200000],
  ["balanced-model", "Balanced Model", 256000],
  ["primary-model", "Primary Model", 272000],
  ["deep-model", "Deep Model", 176000],
  ["gpt-5.5", "GPT-5.5", 1000000],
  ["gpt-5.4", "GPT-5.4", 272000],
  ["gpt-5.3-codex", "GPT-5.3-Codex", 272000],
  ["gemini-3.1-pro", "Gemini-3.1-Pro", 400000],
  ["gemini-3.5-flash", "Gemini-3.5-Flash", 1000000],
  ["glm-5.3", "GLM-5.3", 1000000, ["low", "high", "max"]],
  ["glm-5.2", "GLM-5.2", 1000000, ["high", "xhigh"]],
  ["hy3", "Hy3", 192000, ["low", "high"]],
  ["kimi-k3", "Kimi-K3", 1000000],
  ["kimi-k2.6", "Kimi-K2.6", 256000],
  ["minimax-m3", "MiniMax-M3", 512000],
]

// 2026-12-17 模型 id 清理（对齐 marvis / bohr 的显示名规则）：workbuddy-ai 的
// deepseek-v4.1-flash-sg 在 /v3/config 运行时与 deepseek-v4.1-flash 同名
// （Deepseek-V4.1-Flash），magpie 会把原始 id 小字露出。对外公开成
// deepseek-v4.1-flash-1214-sg、显示名 "DeepSeek V4.1 Flash 1214 (SG)"；
// 上游请求仍发 deepseek-v4.1-flash-sg（apiId），旧 id 继续作请求别名但不列在
// 模型表里。
//
// 2026-12-17 指纹（3489 模型实验室）：workbuddy/deepseek-v4.1-flash 与
// workbuddy-ai/deepseek-v4.1-flash 都判为 1214。2026-12-19 按版本对齐红线
// 把两区的 deepseek-v4.1-flash 对外公开成 deepseek-v4.1-flash-1214、显示名
// "DeepSeek V4.1 Flash 1214"；上游请求仍发 deepseek-v4.1-flash，旧 id 继续
// 作请求别名但不列在模型表里（apiId / api.id 保留上游 raw id）。
// 原 workbuddy-ai/deepseek-v4.1-flash-sg 当轮不在指纹名单，版本待查（OFF_TAKEN
// 仍把它与新公开 id 一起当作可关闭思考的同一家族）。两者都可能出现在账号的
// /v3/config 实时目录里，所以静态表不强行重复列出。
const DEEPSEEK_V41_FLASH_1214 = Object.freeze({
  id: "deepseek-v4.1-flash-1214",
  apiId: "deepseek-v4.1-flash",
  name: "DeepSeek V4.1 Flash 1214",
  // /v3/config 与旧实时目录出现过的显示名回声（大小写不敏感，比较时 lower）
  echoNames: Object.freeze(["Deepseek-V4.1-Flash", "deepseek-v4.1-flash"]),
})
const CN_MODEL_IDS = Object.freeze({
  "deepseek-v4.1-flash": DEEPSEEK_V41_FLASH_1214,
})
const AI_MODEL_IDS = Object.freeze({
  "deepseek-v4.1-flash": DEEPSEEK_V41_FLASH_1214,
  "deepseek-v4.1-flash-sg": Object.freeze({
    id: "deepseek-v4.1-flash-1214-sg",
    apiId: "deepseek-v4.1-flash-sg",
    name: "DeepSeek V4.1 Flash 1214 (SG)",
    // /v3/config 与旧实时目录出现过的显示名回声（大小写不敏感）
    echoNames: Object.freeze(["Deepseek-V4.1-Flash (sg)", "Deepseek-V4.1-Flash SG"]),
  }),
})

// Both providers are the same WorkBuddy product, so they share the official
// app icon (the rounded-square mark from WorkBuddy's own Windows installer)
// rather than an invented letter mark. magpie draws icons inside a rounded
// square tile, and the site favicon is a circle, which leaves that tile's
// corners empty -- see src/workbuddy-icon.mjs for the source and why.
export const PLUGIN_ICON = WORKBUDDY_ICON

export const SITES = Object.freeze({
  workbuddy: Object.freeze({
    id: "workbuddy",
    name: "WorkBuddy",
    displayName: "腾讯 WorkBuddy",
    endpoint: "https://copilot.tencent.com",
    webBase: "https://www.workbuddy.cn",
    authID: "workbuddy-desktop",
    platform: "workbuddy",
    // Jet Hub's domestic WorkBuddy build is the CodeBuddy product family;
    // the compensation user-centre endpoint keys on this code.
    productCode: "codebuddy",
    ai: false,
    app: "5.9.3",
    cli: "2.165.0",
    appName: "WorkBuddy",
    runtime: "local-agent",
    keys: "https://www.workbuddy.cn/profile/keys",
    models: CN_MODELS,
    // 国服 modelIds：deepseek-v4.1-flash 公开成 deepseek-v4.1-flash-1214（apiId 仍是上游 id）。
    modelIds: CN_MODEL_IDS,
    messages: true,
    checkin: true,
    // WorkBuddy's console catalogue: ids that /v3/config's cli agent does
    // not always carry. Public console route (the same one the website uses).
    scopedPath: "/console/enterprises/personal/models",
    compensation: true,
    icon: WORKBUDDY_ICON,
  }),
  "workbuddy-ai": Object.freeze({
    id: "workbuddy-ai",
    name: "WorkBuddy AI",
    displayName: "国际版 WorkBuddy AI",
    endpoint: "https://www.workbuddy.ai",
    webBase: "https://www.workbuddy.ai",
    authID: "workbuddy-desktop-ai",
    platform: "workbuddy-ai",
    productCode: "workbuddy",
    ai: true,
    app: "5.9.3",
    cli: "2.165.0",
    appName: "workbuddy-ai",
    runtime: "local-agent",
    keys: "https://www.workbuddy.ai/profile/keys",
    models: AI_MODELS,
    modelIds: AI_MODEL_IDS,
    // 2026-12-24: 旧的 noImages: /^glm-/ 已移除。2026-10-13 的实测曾见 AI 的
    // glm-5.3-flash / glm-5.3 / glm-5.2 丢图；2026-12-24 实发探图两区 glm-5.3 /
    // glm-5.4 / glm-5.3-flash / glm-5.2 都能读出图内文字，/v3/config 标
    // supportsImages: true，按实时字段走。
    messages: false,
    checkin: false,
    scopedPath: "/console/enterprises/personal/models",
    compensation: false,
    icon: WORKBUDDY_ICON,
  }),
})

// agentOf is the User-Agent WorkBuddy's own desktop client sends its API
// calls (a chat, the product config) with: UserAgentHttpInterceptor's
// buildUserAgent puts the platform (CLIENT_INFO_PLATFORM "WorkBuddy", at the
// app's version) first, then the CLI's applicationName at the same version,
// then CLIENT_INFO_USER_AGENT_EXTENSION, "CLI/<its version>".
//
// It lives here -- on the site table, not in a request module -- because it
// is a client fingerprint these two sites differ in, and because every
// outbound request of this plugin must carry it: a request whose User-Agent
// is this plugin's own name/version is refused upstream (error 10085), and
// any <product>/<version> of ours is refused by the inference gateway. One
// spelling, both egress paths (workbuddy/runtime.mjs's chats and api.mjs's
// generic helper).
export function agentOf(site = SITES.workbuddy) {
  return `WorkBuddy/${site.app} ${site.appName}/${site.app} CLI/${site.cli}`
}

// publicModelOf 返回 site 上 rawId 对应的公开模型映射：接受公开 id、上游真实 id
// （也是旧 id 别名）与带 provider 前缀的写法。该 provider 没有映射（国服）时
// 返回 null，调用方原样透传。
export function publicModelOf(site, rawId) {
  const map = site?.modelIds
  if (!map || typeof rawId !== "string" || !rawId) return null
  const text = rawId.trim()
  const prefix = site?.id ? `${site.id}/` : ""
  const bare = prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text
  if (map[bare]) return map[bare]
  for (const spec of Object.values(map)) {
    if (spec?.id === bare || spec?.apiId === bare) return spec
  }
  return null
}

// bareModelIdOf strips the provider's own prefix ("workbuddy/…") when present.
function bareModelIdOf(site, rawId) {
  const text = String(rawId ?? "").trim()
  const prefix = site?.id ? `${site.id}/` : ""
  return prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text
}

// canonicalModelIdOf：公开 id 或旧 id → 模型表里的公开 id；无映射时也剥掉
// provider 前缀，回声与 served 只写裸公开 id。
export function canonicalModelIdOf(site, rawId) {
  if (typeof rawId !== "string") return rawId
  const text = rawId.trim()
  if (!text) return rawId
  const spec = publicModelOf(site, text)
  return spec ? spec.id : bareModelIdOf(site, text)
}

// upstreamModelIdOf：公开 id 或旧 id → 上游 API 收的真实 id；无映射时剥掉
// provider 前缀，避免把带前缀的 id 发给上游。
export function upstreamModelIdOf(site, rawId) {
  if (typeof rawId !== "string") return rawId
  const text = rawId.trim()
  if (!text) return rawId
  const spec = publicModelOf(site, text)
  return spec ? spec.apiId : bareModelIdOf(site, text)
}

// ---- model metadata rules -------------------------------------------------
//
// 上下文、tag 与显示名的统一规则，runtime / models / context 共用：
//   · 真实上下文 >= 1,000,000 统一写 1,000,000（前端 ctxShort 才显示 1M，
//     而不是 1,048,576 的 1.0M）；
//   · 不足 1M 保留真实值，并用模型 tag 写 Math.round(context/1000)+"K"；
//   · 上游已有 tag 时合并为 "K · 原tag"（紧凑形式 "K·原tag"），总长 <= 16；
//   · 显示名的字母数字串必须包含公开 id 的字母数字串（前端 rawId 规则），
//     否则前端会把 id 作为小字露出。

export const ONE_MILLION = 1_000_000
export const MODEL_TAG_MAX = 16

export function normalizeContext(raw) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return undefined
  return n >= ONE_MILLION ? ONE_MILLION : n
}

export function contextTagOf(context) {
  const n = Number(context)
  if (!Number.isFinite(n) || n <= 0 || n >= ONE_MILLION) return ""
  const thousands = Math.round(n / 1000)
  return thousands > 0 ? `${thousands}K` : ""
}

function wellFormedText(value) {
  const text = String(value ?? "")
  return typeof text.toWellFormed === "function" ? text.toWellFormed() : text
}

function tagCodePoints(text) {
  return Array.from(text)
}

function tagLengthOf(text) {
  return tagCodePoints(text).length
}

export function clipModelTag(value) {
  const text = wellFormedText(value).trim()
  const points = tagCodePoints(text)
  if (points.length <= MODEL_TAG_MAX) return text
  // 按 code point 截断：Array.from 把代理对当作一个字符，绝不切出孤立代理。
  return `${points.slice(0, MODEL_TAG_MAX - 1).join("")}…`
}

export function modelTagOf(context, existingTag = "") {
  const original = wellFormedText(existingTag).trim()
  const ctxTag = contextTagOf(context)
  if (!ctxTag) return clipModelTag(original)
  if (!original) return ctxTag
  const spaced = `${ctxTag} · ${original}`
  if (tagLengthOf(spaced) <= MODEL_TAG_MAX) return spaced
  const compact = `${ctxTag}·${original}`
  if (tagLengthOf(compact) <= MODEL_TAG_MAX) return compact
  return clipModelTag(compact)
}

export function idKeyOf(value) {
  return String(value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
}

export function displayNameOf(id, rawName) {
  const modelId = String(id ?? "").trim()
  const raw = String(rawName ?? "").trim()
  if (!modelId) return raw
  if (!raw) return modelId
  const idKey = idKeyOf(modelId)
  if (!idKey || idKeyOf(raw).includes(idKey)) return raw
  const rawKey = idKeyOf(raw)
  if (rawKey && idKey.startsWith(rawKey)) {
    const missing = idKey.length - rawKey.length
    const matches = [...modelId.matchAll(/[\p{L}\p{N}]/gu)]
    if (missing > 0 && matches.length >= missing) {
      const start = matches[matches.length - missing].index
      const suffix = modelId.slice(start).trim()
      const candidate = suffix ? `${raw} ${suffix}` : raw
      if (idKeyOf(candidate).includes(idKey)) return candidate
    }
  }
  return `${raw} (${modelId})`
}
