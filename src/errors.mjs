// src/errors.mjs —— 上游错误分类、中文提示、429 Retry-After 与本地冷却响应
//
// 目标：
//   · 429 解析并透传 Retry-After（秒 / HTTP 日期），同时给调用方一个可用的冷却毫秒数；
//   · 403 拆成风控 / 内容过滤 / 权限三类，分别给中文 hint 与稳定 header；
//   · 402 / 404 / 5xx / Timeout / Abort 给中文 hint，状态码与上游原文保持可读；
//   · 所有要进入错误体的文本先过 redactText。
// 不是登录失效的 401 不在这里造，仍由 runtime 的 signedOut / keyRefused 处理。

import { redactText } from "./redact.mjs"

export const KIND_HEADER = "X-WorkBuddy-Error-Kind"
// x-magpie-error-model：实际发往上游的模型 id（公开 id 映射后是 raw id），
// 每个非 2xx 响应都带；JSON 错误体再补顶层 model 与 error.model（已有不动）。
export const ERROR_MODEL_HEADER = "x-magpie-error-model"

export const CODES = Object.freeze({
  sessionExpired: "session_expired",
  auditBlocked: "audit_blocked",
  invalidRequest: "invalid_request",
  modelNotFound: "model_not_found",
  rateLimited: "rate_limited",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  upstreamError: "upstream_error",
})

export const HINTS = Object.freeze({
  quota:
    "上游余额或套餐积分不足（402）：请检查 WorkBuddy 账号的套餐与积分余额，充值或更换账号后再试；这不是提示词或密钥问题。",
  model_unavailable:
    "上游找不到这个模型或路由（404）：请在模型列表里重新选择可用的模型；国际版没有 Messages 路由，Claude 模型会走 Chat。",
  rate_limited:
    "上游限流（429 请求过于频繁或并发超限）：已按 Retry-After 做本地冷却，请等待后再试，不要并发重试。",
  window_limit:
    "该模型的免费额度已用完（429）：到提示的重置时间后再试，或切换其他模型；其他模型不受影响，不做账号级冷却。",
  risk_control:
    "上游风控拦截（403 风控/账号异常）：这不是登录失效；请暂停并发与重试，等待冷却结束，必要时按 WorkBuddy 提示申诉。",
  content_filtered:
    "上游内容或渠道过滤（403 内容拦截）：不是登录或密钥问题；请调整 system 提示词首句后重试。",
  permission_denied:
    "上游权限不足（403）：当前账号、套餐或企业授权无权访问该模型/接口；不是登录失效，请检查授权或换模型。",
  upstream_unavailable:
    "上游服务暂时不可用（5xx）：稍后重试；若持续出现请查看 WorkBuddy 状态或换账号/模型。",
  timeout:
    "等待上游响应超时（504）：请稍后重试；长回答请确认网络稳定，不要并发重试。",
  aborted:
    "请求已取消（客户端中断）：本次回答未完成，可重新发送。",
  auth_expired:
    "WorkBuddy 登录态/密钥已失效（401）：请重新登录或更新 API Key。",
  upstream_error:
    "上游返回了错误（未归类）：请查看原始消息；必要时重试或换模型。",
})

const TI_CAP_MS = 30 * 60 * 1000

/** 把 Retry-After 的值（秒或 HTTP 日期）解析成毫秒；无法解析返回 0。 */
export function parseRetryAfter(value, now = Date.now) {
  if (value === undefined || value === null) return 0
  const raw = String(value).trim()
  if (!raw) return 0
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw)
    if (!Number.isFinite(seconds) || seconds < 0) return 0
    return Math.min(TI_CAP_MS, Math.ceil(seconds * 1000))
  }
  const at = Date.parse(raw)
  if (!Number.isFinite(at)) return 0
  const ms = at - Number(now())
  if (ms <= 0) return 0
  return Math.min(TI_CAP_MS, ms)
}

export function headerValueOf(headers, name) {
  if (!headers) return ""
  if (typeof headers.get === "function") {
    const value = headers.get(name)
    return value === null || value === undefined ? "" : String(value).trim()
  }
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) return String(headers[key] ?? "").trim()
  }
  return ""
}

/** 从响应头里读 Retry-After（兼容 x-ratelimit-reset-after 兜底）。 */
export function retryAfterMsOf(headers, now = Date.now) {
  const direct = parseRetryAfter(headerValueOf(headers, "retry-after"), now)
  if (direct > 0) return direct
  return parseRetryAfter(headerValueOf(headers, "x-ratelimit-reset-after"), now)
}

const RISK_PATTERN =
  /11140|restricted due to unusual activity|账号存在异常行为|帳號存在異常行為|risk[ _-]?control|风控拦截|风控冷却/i
const CONTENT_PATTERN =
  /unapproved channel|illegal api invocation|content[ _-]?filter|content_filter|sensitive|安全过滤|内容过滤|audit[ _-]?failed|违规内容|11128/i
const PERMISSION_PATTERN =
  /permission|forbidden|not[ _-]?allowed|no access|not entitled|11158|权限不足|无权限|未开通|未授权|企业授权/i
const QUOTA_PATTERN =
  /credits exhausted|额度已用尽|insufficient.?quota|quota exceeded|余额不足|积分不足|14018|active credit package/i
// WorkBuddy's free-model window refusal (429): names the reset and says the
// other models still work ("alternatively, you can switch to the other
// models"). It is a model's own allowance, not account-wide congestion, so
// it must not put the whole account in the 60s rate-limit cooldown.
const WINDOW_PATTERN =
  /usage exceeds frequency limit|your usage will reset at|使用量已超出频率限制|切换其他模型继续使用/i
const MODEL_PATTERN =
  /model.*(not found|not exist|not allowed|unavailable)|no such model|route not found|模型不存在|模型不可用|无效模型/i

/**
 * 分类一个上游错误。返回 { kind, status, retryAfterMs, hint, cooldown }。
 * 只做纯判定，不读网络、不写冷却状态。
 */
export function classifyUpstream({ status, text = "", headers = null, error = null, now = Date.now } = {}) {
  const rawStatus = Number(status ?? error?.status)
  const numeric = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 0
  const body = String(text ?? error?.message ?? "")
  const retryAfterMs = retryAfterMsOf(headers, now)

  if (error?.name === "AbortError" || error?.code === "ABORT_ERR") {
    return { kind: "aborted", status: 499, retryAfterMs: 0, hint: HINTS.aborted, cooldown: false }
  }
  if (error?.name === "TimeoutError" || error?.code === "ETIMEDOUT" || error?.code === "UND_ERR_HEADERS_TIMEOUT") {
    return { kind: "timeout", status: 504, retryAfterMs: 0, hint: HINTS.timeout, cooldown: false }
  }
  if (numeric === 401) {
    return { kind: "auth_expired", status: 401, retryAfterMs, hint: HINTS.auth_expired, cooldown: false }
  }
  if (numeric === 402) {
    return { kind: "quota", status: 402, retryAfterMs, hint: HINTS.quota, cooldown: false }
  }
  if (numeric === 404) {
    return { kind: "model_unavailable", status: 404, retryAfterMs, hint: HINTS.model_unavailable, cooldown: false }
  }
  if (numeric === 429) {
    if (WINDOW_PATTERN.test(body)) {
      return { kind: "window_limit", status: 429, retryAfterMs, hint: HINTS.window_limit, cooldown: false }
    }
    if (QUOTA_PATTERN.test(body)) {
      return { kind: "quota", status: 429, retryAfterMs, hint: HINTS.quota, cooldown: false }
    }
    return { kind: "rate_limit", status: 429, retryAfterMs, hint: HINTS.rate_limited, cooldown: true }
  }
  if (numeric === 403) {
    if (CONTENT_PATTERN.test(body)) {
      return { kind: "content_filtered", status: 403, retryAfterMs, hint: HINTS.content_filtered, cooldown: false }
    }
    if (RISK_PATTERN.test(body)) {
      return { kind: "risk_control", status: 403, retryAfterMs, hint: HINTS.risk_control, cooldown: true }
    }
    if (PERMISSION_PATTERN.test(body)) {
      return { kind: "permission_denied", status: 403, retryAfterMs, hint: HINTS.permission_denied, cooldown: false }
    }
    return { kind: "permission_denied", status: 403, retryAfterMs, hint: HINTS.permission_denied, cooldown: false }
  }
  if (numeric >= 500) {
    return { kind: "upstream_unavailable", status: numeric, retryAfterMs, hint: HINTS.upstream_unavailable, cooldown: false }
  }
  if (numeric === 0 && MODEL_PATTERN.test(body)) {
    return { kind: "model_unavailable", status: 404, retryAfterMs, hint: HINTS.model_unavailable, cooldown: false }
  }
  if (numeric === 0 && QUOTA_PATTERN.test(body)) {
    return { kind: "quota", status: 402, retryAfterMs, hint: HINTS.quota, cooldown: false }
  }
  return { kind: "upstream_error", status: numeric || 502, retryAfterMs, hint: HINTS.upstream_error, cooldown: false }
}

export function hintFor(kind) {
  return HINTS[kind] ?? HINTS.upstream_error
}

export function errorCodeOf(kind) {
  switch (kind) {
    case "auth_expired":
      return CODES.sessionExpired
    case "content_filtered":
      return CODES.auditBlocked
    case "quota":
      return CODES.upstreamError
    case "model_unavailable":
      return CODES.modelNotFound
    case "rate_limit":
      return CODES.rateLimited
    case "window_limit":
      return CODES.rateLimited
    case "risk_control":
      return CODES.upstreamUnavailable
    case "upstream_unavailable":
      return CODES.upstreamUnavailable
    case "timeout":
      return CODES.upstreamTimeout
    case "aborted":
      return CODES.upstreamError
    default:
      return CODES.upstreamError
  }
}

export function errorTypeOf(kind) {
  if (kind === "auth_expired") return "authentication_error"
  if (kind === "quota" || kind === "window_limit") return "insufficient_quota"
  if (kind === "rate_limit") return "rate_limit_error"
  if (kind === "content_filtered" || kind === "risk_control" || kind === "permission_denied") return "permission_error"
  if (kind === "model_unavailable") return "invalid_request_error"
  return "upstream_error"
}

function withHint(message, hint) {
  const clean = redactText(message || "").trim()
  if (!clean) return hint
  if (clean.includes(hint)) return clean
  return `${clean} — ${hint}`
}

function jsonResponse(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}

/**
 * withErrorModel 给一个非 2xx 响应带上模型归属：响应头 x-magpie-error-model 写
 * 实际发往上游的模型 id；body 为 true 且正文是 JSON 对象时，补顶层 model 与
 * error.model（上游已有则不动）。body 为 false 时只加头，正文逐字保留（上游
 * 400 的 tooLong 判据靠正文原文）。
 */
export async function withErrorModel(res, model = "", { body = true } = {}) {
  const id = typeof model === "string" ? model.trim() : ""
  if (!res || res.status < 400 || !id) return res
  if (!body) {
    const headers = new Headers(res.headers)
    if (!headers.get(ERROR_MODEL_HEADER)) headers.set(ERROR_MODEL_HEADER, id)
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  }
  let text
  try {
    text = await res.text()
  } catch {
    return res
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = undefined
  }
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  if (!headers.get(ERROR_MODEL_HEADER)) headers.set(ERROR_MODEL_HEADER, id)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return new Response(text, { status: res.status, statusText: res.statusText, headers })
  }
  if (parsed.model === undefined) parsed.model = id
  if (parsed.error && typeof parsed.error === "object" && !Array.isArray(parsed.error) && parsed.error.model === undefined) {
    parsed.error.model = id
  }
  if (!headers.get("content-type")) headers.set("content-type", "application/json; charset=utf-8")
  return new Response(JSON.stringify(parsed), { status: res.status, statusText: res.statusText, headers })
}

/** 本地冷却期内的阻断响应：不发上游，带 Retry-After 与中文提示。 */
export function cooldownResponse(site, block = {}, { model = "" } = {}) {
  const retryAfterSec = Math.max(1, Math.ceil(Number(block.retryAfterMs ?? 0) / 1000))
  const risk = block.kind === "risk_control"
  const status = risk ? 503 : 429
  const kind = risk ? "risk_control" : "rate_limit"
  const id = typeof model === "string" ? model.trim() : ""
  const message = risk
    ? `${site?.name ?? "WorkBuddy"} 账号处于风控冷却，请 ${retryAfterSec} 秒后再试`
    : `${site?.name ?? "WorkBuddy"} 账号处于限流冷却，请 ${retryAfterSec} 秒后再试`
  const hint = risk ? HINTS.risk_control : HINTS.rate_limited
  const headers = {
    [KIND_HEADER]: risk ? "risk_control_cooldown" : "rate_limit_cooldown",
    "X-Magpie-Sign-In": "kept",
    "Retry-After": String(retryAfterSec),
    ...(id ? { [ERROR_MODEL_HEADER]: id } : {}),
  }
  return jsonResponse(
    status,
    {
      ...(id ? { model: id } : {}),
      error: {
        message: `${message} — ${hint}`,
        type: errorTypeOf(kind),
        code: errorCodeOf(kind),
        status,
        retry_after: retryAfterSec,
        ...(id ? { model: id } : {}),
      },
    },
    headers,
  )
}

export function timeoutResponse(site, timeoutMs, { firstPacket = true, model = "" } = {}) {
  const seconds = Math.max(1, Math.round(Number(timeoutMs || 0) / 1000))
  const id = typeof model === "string" ? model.trim() : ""
  const message = withHint(
    firstPacket
      ? `等待 ${site?.name ?? "WorkBuddy"} 响应首包超时（${seconds} 秒）`
      : `${site?.name ?? "WorkBuddy"} 流式响应空闲超时（${seconds} 秒没有新数据）`,
    HINTS.timeout,
  )
  return jsonResponse(
    504,
    { ...(id ? { model: id } : {}), error: { message, type: "upstream_error", code: CODES.upstreamTimeout, status: 504, ...(id ? { model: id } : {}) } },
    { [KIND_HEADER]: "timeout", "X-Magpie-Sign-In": "kept", ...(id ? { [ERROR_MODEL_HEADER]: id } : {}) },
  )
}

export function abortResponse(site, { model = "" } = {}) {
  const id = typeof model === "string" ? model.trim() : ""
  const message = withHint(`${site?.name ?? "WorkBuddy"} 请求已取消`, HINTS.aborted)
  return jsonResponse(
    499,
    { ...(id ? { model: id } : {}), error: { message, type: "upstream_error", code: CODES.upstreamError, status: 499, ...(id ? { model: id } : {}) } },
    { [KIND_HEADER]: "aborted", "X-Magpie-Sign-In": "kept", ...(id ? { [ERROR_MODEL_HEADER]: id } : {}) },
  )
}

/** SSE 流内超时 / 读取错误帧（type 与 status 齐全，符合 ERROR-CODES §5）。 */
export function streamErrorFrame(site, kind, timeoutMs = 0, { model = "" } = {}) {
  const id = typeof model === "string" ? model.trim() : ""
  const modelField = id ? { model: id } : {}
  if (kind === "timeout" || kind === "stream_first_chunk_timeout" || kind === "stream_idle_timeout") {
    const first = kind === "stream_first_chunk_timeout"
    const seconds = Math.max(1, Math.round(Number(timeoutMs || 0) / 1000))
    const message = withHint(
      first
        ? `等待 ${site?.name ?? "WorkBuddy"} 流式首包超时（${seconds} 秒）`
        : `${site?.name ?? "WorkBuddy"} 流式响应空闲超时（${seconds} 秒没有新数据）`,
      HINTS.timeout,
    )
    return {
      error: {
        message,
        type: "upstream_error",
        code: CODES.upstreamTimeout,
        status: 504,
        kind: first ? "stream_first_chunk_timeout" : "stream_idle_timeout",
        ...modelField,
      },
    }
  }
  return {
    error: {
      message: withHint(String(kind?.message ?? kind ?? "流式响应读取失败"), HINTS.upstream_error),
      type: "upstream_error",
      code: CODES.upstreamError,
      status: 502,
      ...modelField,
    },
  }
}

function looksHtml(text) {
  return /^\s*<(?:!doctype|html|head|body)/i.test(text)
}

function stripHtml(text) {
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/** 给已读到的错误文本挂上 hint（保留上游原文与状态码）。 */
export function annotateErrorText(status, text, info) {
  const raw = String(text ?? "")
  const hint = info?.hint || HINTS.upstream_error
  const code = errorCodeOf(info?.kind)
  const type = errorTypeOf(info?.kind)
  if (raw.includes(hint)) {
    return { body: raw, contentType: null }
  }
  if (!raw.trim()) {
    return {
      body: JSON.stringify({ error: { message: hint, type, code, status } }),
      contentType: "application/json; charset=utf-8",
    }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = undefined
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const v = parsed
    let message = ""
    if (v.error && typeof v.error === "object") {
      message = typeof v.error.message === "string" ? v.error.message : typeof v.error.msg === "string" ? v.error.msg : ""
      v.error.message = withHint(message || raw, hint)
      if (v.error.type === undefined) v.error.type = type
      if (v.error.code === undefined) v.error.code = code
    } else if (typeof v.error === "string") {
      message = v.error
      v.error = { message: withHint(message, hint), type, code, status }
    } else if (typeof v.message === "string") {
      message = v.message
      v.message = withHint(message, hint)
      if (v.error === undefined) v.error = { message: v.message, type, code, status }
    } else if (typeof v.msg === "string") {
      message = v.msg
      v.msg = withHint(message, hint)
      if (v.error === undefined) v.error = { message: v.msg, type, code, status }
    } else {
      v.error = { message: withHint(redactText(raw).slice(0, 500), hint), type, code, status }
    }
    return { body: JSON.stringify(v), contentType: "application/json; charset=utf-8" }
  }
  if (looksHtml(raw)) {
    const clean = stripHtml(raw).slice(0, 400)
    return {
      body: JSON.stringify({ error: { message: withHint(clean, hint), type, code, status } }),
      contentType: "application/json; charset=utf-8",
    }
  }
  return { body: withHint(raw, hint), contentType: null }
}

/**
 * 读错误响应、分类、记冷却并挂 hint。已有 KIND_HEADER 的响应（explained / notFree /
 * timeout / cooldown）只补记冷却，不改正文。
 */
export async function classifyResponse(res, { gate = null, key = "", site = null, model = "" } = {}) {
  if (!res || res.status < 400) return res
  const id = typeof model === "string" ? model.trim() : ""
  // 未分类的出口（400/401 与已有 KIND_HEADER 的本插件响应）只补 x-magpie-error-model 头，正文不动
  const onlyHeader = (r) => {
    if (!id || r.headers.get(ERROR_MODEL_HEADER)) return r
    const headers = new Headers(r.headers)
    headers.set(ERROR_MODEL_HEADER, id)
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers })
  }
  const existing = res.headers.get(KIND_HEADER)
  if (existing) {
    if (existing === "risk_control" && gate && key) gate.noteRisk(key)
    return onlyHeader(res)
  }
  if (res.status < 402 && res.status !== 403 && res.status !== 404) return onlyHeader(res)
  if (res.status === 401) return onlyHeader(res)
  if (![402, 403, 404, 405, 408, 409, 429].includes(res.status) && res.status < 500) return onlyHeader(res)

  let text
  try {
    text = await res.text()
  } catch {
    return res
  }
  const info = classifyUpstream({ status: res.status, text, headers: res.headers })
  if (info.kind === "auth_expired") return onlyHeader(res)
  if (info.kind === "rate_limit" && gate && key) {
    gate.noteRateLimit(key, info.retryAfterMs)
  } else if (info.kind === "risk_control" && gate && key) {
    gate.noteRisk(key)
  }
  const { body, contentType } = annotateErrorText(res.status, text, info)
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  headers.set(KIND_HEADER, info.kind)
  if (!headers.get("X-Magpie-Sign-In")) headers.set("X-Magpie-Sign-In", "kept")
  if (contentType) headers.set("content-type", contentType)
  const out = new Response(body, { status: res.status, statusText: res.statusText, headers })
  return id ? withErrorModel(out, id) : out
}
