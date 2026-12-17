// src/echo-model.mjs —— 成功响应的 model 回声规则与 reasoning 双写
//
// 只重写「已知 / 等价」回声：
//   · 上游原样回显请求的 model（或带 provider 前缀的同一 id）；
//   · 站点公开模型映射里的 apiId / 旧 id 别名（如 workbuddy-ai 请求公开 id
//     deepseek-v4.1-flash-1214-sg，上游回声仍是 deepseek-v4.1-flash-sg）；
//   · 上游回显站点静态表或映射里的显示名（如 Deepseek-V4.1-Flash、
//     DeepSeek V4.1 Flash 1214 (SG)）；
//   · 以后实测确认的假标签放进 KNOWN_ECHO_LABELS。
// 其他任何 model 值（例如 deepseek-v4.1-flash 或其他真实模型）一律透传，
// 让 magpie 的 swapped 检测能看到真实换模型；绝不按前缀或大小写猜测。
//
// SSE 使用 sse-stream.mjs 的事件级转换：未命中的帧逐字节原样输出，
// 命中时把多行 data 合并后的 payload 重写；同时给 delta/message 双写
// reasoning_content 与 reasoning，避免只读其中一个字段的客户端看不到思考。

import { transformSseStream } from "./sse-stream.mjs"
import { streamErrorFrame } from "./errors.mjs"
import { publicModelOf } from "./sites.mjs"

export const KNOWN_ECHO_LABELS = Object.freeze({})

// 两区实时目录里都可能出现、但静态表不一定列出的已知显示名（小写 → 模型 id）。
// 只用于判断「是不是同一模型的显示名回声」；不会新增或修改任何模型 id。
export const SHARED_DISPLAY_LABELS = Object.freeze({
  "deepseek-v4.1-flash": "deepseek-v4.1-flash",
  "deepseek-v4.1-flash (sg)": "deepseek-v4.1-flash-sg",
  "deepseek-v4-pro": "deepseek-v4-pro",
})

export function knownEchoLabelsOf(site) {
  const out = { ...SHARED_DISPLAY_LABELS }
  for (const entry of site?.models ?? []) {
    const id = String(entry?.[0] ?? "")
    const name = String(entry?.[1] ?? "")
    if (!id || !name) continue
    out[name.trim().toLowerCase()] = id
  }
  // 公开模型映射里的显示名与旧实时目录回声优先于共享表（只对该 provider 生效）
  for (const spec of Object.values(site?.modelIds ?? {})) {
    if (!spec?.id) continue
    if (spec.name) out[String(spec.name).trim().toLowerCase()] = spec.id
    for (const alias of spec.echoNames ?? []) {
      const key = String(alias ?? "").trim().toLowerCase()
      if (key) out[key] = spec.id
    }
  }
  return out
}

function stripProviderOf(requested, site) {
  const id = site?.id ? `${site.id}/` : ""
  if (id && requested.startsWith(id)) return requested.slice(id.length)
  return requested
}

/**
 * 返回应写回的最终 model 值；返回 null 表示不改（等价原值或未知值）。
 */
export function servedEchoModelFor(value, requestedModel, { site = null, labels = null } = {}) {
  if (typeof value !== "string" || typeof requestedModel !== "string") return null
  const served = value.trim()
  const requested = requestedModel.trim()
  if (!served || !requested) return null
  const bare = stripProviderOf(requested, site)

  // 等价回显：与请求完全一致 → 无需改；大小写差异 / 带 provider 前缀或请求自带前缀 → 收敛到 requested
  if (served === requested) return null
  if (served.toLowerCase() === bare.toLowerCase()) return requested
  if (site?.id && served === `${site.id}/${bare}`) return requested

  // 公开 id 与上游 apiId / 旧 id 别名是同一模型：等价回声收敛回 requested
  const spec = publicModelOf(site, bare)
  const canonical = spec ? spec.id : bare
  const equivalents = new Set([bare.toLowerCase(), canonical.toLowerCase()])
  if (spec) {
    equivalents.add(spec.id.toLowerCase())
    equivalents.add(spec.apiId.toLowerCase())
  }
  const servedBare = site?.id && served.startsWith(`${site.id}/`) ? served.slice(String(site.id).length + 1) : served
  if (equivalents.has(servedBare.toLowerCase())) return requested

  // 站点静态表 / 映射的显示名回声（大小写不敏感，但仍要求精确同名，不做模糊匹配）
  const map = labels ?? knownEchoLabelsOf(site)
  const hit = map[served.toLowerCase()]
  if (hit && (hit === bare || hit === canonical)) return requested

  // 显式登记的假标签（只认表内条目）
  if (Object.prototype.hasOwnProperty.call(KNOWN_ECHO_LABELS, served)) {
    const mapped = KNOWN_ECHO_LABELS[served]
    if (mapped === "*" || mapped === bare || mapped === requested) return requested
  }
  return null
}

/** 双写 reasoning_content ↔ reasoning（只补缺失或空串的一侧，已有内容不覆盖）。 */
export function doubleWriteReasoning(payload) {
  let changed = false
  const choices = Array.isArray(payload?.choices) ? payload.choices : []
  for (const choice of choices) {
    if (!choice || typeof choice !== "object") continue
    for (const key of ["delta", "message"]) {
      const part = choice[key]
      if (!part || typeof part !== "object") continue
      const reasoningContent = part.reasoning_content
      const reasoning = part.reasoning
      if (
        typeof reasoningContent === "string" &&
        reasoningContent.length > 0 &&
        (typeof reasoning !== "string" || reasoning.length === 0)
      ) {
        part.reasoning = reasoningContent
        changed = true
      } else if (
        typeof reasoning === "string" &&
        reasoning.length > 0 &&
        (typeof reasoningContent !== "string" || reasoningContent.length === 0)
      ) {
        part.reasoning_content = reasoning
        changed = true
      }
    }
  }
  return changed
}

function rewriteModelFields(payload, requestedModel, opts) {
  let changed = false
  if (typeof payload?.model === "string") {
    const echo = servedEchoModelFor(payload.model, requestedModel, opts)
    if (echo !== null && echo !== payload.model) {
      payload.model = echo
      changed = true
    }
  }
  // Anthropic Messages 的 message_start：model 在 message 里
  if (payload?.message && typeof payload.message === "object" && typeof payload.message.model === "string") {
    const echo = servedEchoModelFor(payload.message.model, requestedModel, opts)
    if (echo !== null && echo !== payload.message.model) {
      payload.message.model = echo
      changed = true
    }
  }
  return changed
}

/** 改写一个已解析的成功响应对象；返回是否改动。 */
export function rewritePayload(payload, requestedModel, opts = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false
  let changed = rewriteModelFields(payload, requestedModel, opts)
  if (doubleWriteReasoning(payload)) changed = true
  return changed
}

/** 一个 SSE 事件（event.data 已拼好）需要改写时返回新的 data 字符串，否则 null。 */
export function rewriteSseEvent(event, requestedModel, opts = {}) {
  const data = typeof event?.data === "string" ? event.data.trim() : ""
  if (!data || data === "[DONE]") return null
  let payload
  try {
    payload = JSON.parse(data)
  } catch {
    return null
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  return rewritePayload(payload, requestedModel, opts) ? JSON.stringify(payload) : null
}

function maybeInteresting(text) {
  return text.includes('"model"') || text.includes('"reasoning')
}

/**
 * 规范化一个成功的 200 响应：
 *   · SSE：事件级 model 回声 + reasoning 双写 + [DONE] 补齐/停读 + 首包/空闲超时；
 *   · JSON：只在命中回声/思考字段时改写，未改动返回原 Response；
 *   · 其它 content-type 原样返回。
 */
export async function normalizeSuccessResponse(
  res,
  { requestedModel = "", site = null, native = false, firstChunkTimeoutMs = 0, idleTimeoutMs = 0 } = {},
) {
  if (!res || !res.body) return res
  const contentType = res.headers.get("content-type") ?? ""
  const looksSse = /event-stream/i.test(contentType)
  const looksJson = !looksSse && /json/i.test(contentType)

  if (looksSse) {
    const headers = new Headers(res.headers)
    headers.delete("content-length")
    headers.delete("content-encoding")
    const opts = { site, labels: knownEchoLabelsOf(site) }
    const stream = transformSseStream(res.body, {
      transformEvent: (event) => rewriteSseEvent(event, requestedModel, opts),
      padDone: !native,
      firstChunkTimeoutMs,
      idleTimeoutMs,
      timeoutMode: native ? "error" : "sse",
      timeoutFrame: (kind, ms) => streamErrorFrame(site, kind, ms),
      errorFrame: (error) => streamErrorFrame(site, error),
    })
    return new Response(stream, { status: res.status, statusText: res.statusText, headers })
  }

  if (!looksJson) return res
  // 响应 JSON 里没有任何可能相关的字段时直接返回原 Response，避免无谓解析大 JSON
  let text
  try {
    text = await res.clone().text()
  } catch {
    return res
  }
  if (!maybeInteresting(text)) return res
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    return res
  }
  const opts = { site, labels: knownEchoLabelsOf(site) }
  if (!rewritePayload(payload, requestedModel, opts)) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(JSON.stringify(payload), { status: res.status, statusText: res.statusText, headers })
}
