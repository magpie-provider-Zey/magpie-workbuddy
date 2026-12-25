// src/echo-model.mjs —— 成功响应的 model 回声归一与 reasoning 双写
//
// 成功响应里的 model 统一改写为请求的公开模型 id：
//   · 请求模型先经 canonicalModelIdOf 归一（公开 id / 上游 apiId / 旧别名 /
//     剥掉 provider 前缀），写回响应时只写裸公开 id；
//   · 非流式 JSON 的 payload.model、Anthropic message_start 的
//     payload.message.model、流式每个 SSE 帧的 payload.model 都无条件写回；
//   · 上游返回未登记的 raw id、日期快照 id、显示名或其他模型值时同样写回，
//     不把上游 raw id 透传给宿主，usage 帧与 served 保持一致；
//   · 请求没有可识别的 model 时（空串）不改写。
//
// SSE 使用 sse-stream.mjs 的事件级转换：未改动的帧逐字节原样输出，
// 改写时把多行 data 合并后的 payload 重写；同时给 delta/message 双写
// reasoning_content 与 reasoning，避免只读其中一个字段的客户端看不到思考。

import { transformSseStream } from "./sse-stream.mjs"
import { KIND_HEADER, streamErrorFrame } from "./errors.mjs"
import { canonicalModelIdOf } from "./sites.mjs"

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

/**
 * 返回应写回的最终 model 值（请求的裸公开 id）；返回 null 表示无需改动
 * （值已经等于目标）或请求没有可识别的 model。上游任何其他 model 值都
 * 统一收敛到请求的公开 id，不把 raw id 透传给宿主。
 */
export function servedEchoModelFor(value, requestedModel, { site = null } = {}) {
  if (typeof value !== "string" || typeof requestedModel !== "string") return null
  const requested = canonicalModelIdOf(site, requestedModel.trim())
  if (!requested) return null
  const served = value.trim()
  if (served === requested) return value === requested ? null : requested
  return requested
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
  // 成功响应的 usage（含厂商附带的 quota）交给调用方记录；不改变是否改写的返回值
  if (typeof opts?.onUsage === "function") {
    const usage = payload.usage ?? payload.message?.usage
    if (usage && typeof usage === "object" && !Array.isArray(usage)) {
      try {
        opts.onUsage(usage, payload)
      } catch {}
    }
  }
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

function maybeInteresting(text, opts) {
  if (text.includes('"model"') || text.includes('"reasoning')) return true
  return typeof opts?.onUsage === "function" && (text.includes('"usage"') || text.includes('"quota"'))
}

const SNIFF_MAX_CHARS = 1024
// A first SSE event whose JSON payload is longer than SNIFF_MAX_CHARS may
// still be arriving (the prefix cut it mid-object). While the prefix could
// become a structured SSE event, keep peeking up to this hard cap instead of
// dropping a >1KB frame as plain text and leaking its model.
const SNIFF_OPEN_MAX_CHARS = 64 * 1024

function readTimeoutError(first, ms) {
  const error = new Error(first ? "等待上游流式首包超时" : "上游流式响应空闲超时")
  error.name = "TimeoutError"
  error.code = first ? "stream_first_chunk_timeout" : "stream_idle_timeout"
  error.timeoutMs = ms
  error.firstChunk = first
  return error
}

async function readWithTimeout(reader, ms, first) {
  const timeout = Number(ms)
  if (!(timeout > 0)) return reader.read()
  let timer
  try {
    const result = await Promise.race([
      reader.read(),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), timeout)
      }),
    ])
    if (result?.timedOut) throw readTimeoutError(first, timeout)
    return result
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// isStructuredSseData accepts only a data payload that is `[DONE]` or a
// complete JSON object/array: plain text such as `data: note` must not be
// treated as SSE just because it starts with "data:".
function isStructuredSseData(text) {
  const payload = String(text ?? "").trim()
  if (!payload) return false
  if (payload === "[DONE]") return true
  if (!payload.startsWith("{") && !payload.startsWith("[")) return false
  try {
    const parsed = JSON.parse(payload)
    return parsed !== null && typeof parsed === "object"
  } catch {
    return false
  }
}

function bodyKindOf(text) {
  const trimmed = String(text ?? "").replace(/^﻿/, "").trimStart()
  if (!trimmed) return ""
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json"
  // SSE only when there is a data: payload that is parseable JSON or
  // data: [DONE]. A leading ":" comment or "data: note" plain text stays
  // text, so no [DONE] is appended and the body is passed through as is.
  let dataLines = []
  const flushData = () => {
    if (!dataLines.length) return false
    const payload = dataLines.join("\n")
    dataLines = []
    return isStructuredSseData(payload)
  }
  for (const line of trimmed.split(/\r\n|\r|\n/)) {
    if (line === "") {
      if (flushData()) return "sse"
      continue
    }
    if (/^data:/.test(line)) {
      dataLines.push(line.slice(5).replace(/^ /, ""))
      continue
    }
    if (/^(?:event|id|retry):/.test(line) || line.startsWith(":")) continue
    // A non-SSE line cannot belong to a structured event.
    dataLines = []
  }
  return flushData() ? "sse" : ""
}

// bodyMayBeOpenSse says a prefix cut before a complete event may still turn
// into a structured SSE event: a `data:` payload has begun a JSON object or
// array (or `[DONE]`) and has not closed yet. Plain text such as
// `data: note` is never an open SSE payload.
function bodyMayBeOpenSse(text) {
  const trimmed = String(text ?? "").replace(/^﻿/, "").trimStart()
  if (!trimmed || trimmed.startsWith("{") || trimmed.startsWith("[")) return false
  let dataLines = []
  let open = false
  const examine = () => {
    if (!dataLines.length) return false
    const payload = dataLines.join("\n")
    if (isStructuredSseData(payload)) {
      open = false
      return true
    }
    const head = payload.trimStart()
    open = head.startsWith("{") || head.startsWith("[")
    return false
  }
  for (const line of trimmed.split(/\r\n|\r|\n/)) {
    if (line === "") {
      examine()
      dataLines = []
      continue
    }
    if (/^data:/.test(line)) {
      dataLines.push(line.slice(5).replace(/^ /, ""))
      const head = dataLines.join("\n").trimStart()
      if (head.startsWith("{") || head.startsWith("[")) open = true
      continue
    }
    if (/^(?:event|id|retry):/.test(line) || line.startsWith(":")) continue
    dataLines = []
    open = false
  }
  if (dataLines.length) examine()
  return open
}

function timeoutInfoOf(error) {
  if (error?.name !== "TimeoutError") return null
  return { first: Boolean(error.firstChunk), ms: Number(error.timeoutMs) || 0 }
}

function timeoutFrameResponse(site, timeout, model = "") {
  const kind = timeout.first ? "stream_first_chunk_timeout" : "stream_idle_timeout"
  const id = typeof model === "string" ? model.trim() : ""
  return new Response(JSON.stringify(streamErrorFrame(site, kind, timeout.ms, { model: id })), {
    status: 504,
    statusText: "Gateway Timeout",
    headers: {
      "content-type": "application/json; charset=utf-8",
      [KIND_HEADER]: "timeout",
      "X-Magpie-Sign-In": "kept",
      ...(id ? { "x-magpie-error-model": id } : {}),
    },
  })
}

function cancelBodyQuietly(stream) {
  try {
    stream?.cancel?.().catch(() => {})
  } catch {}
}

// sniffBodyKind peeks a small prefix of a clone (never the original body) for
// responses whose content-type is missing or text/plain: an upstream that
// forgets the header must not leak its model. The peek uses the same
// first-chunk / idle timeout contract as the SSE transform, so a stalled body
// cannot bypass the timeouts and hang here forever.
async function sniffBodyKind(res, { firstChunkTimeoutMs = 0, idleTimeoutMs = 0 } = {}) {
  let reader
  try {
    reader = res.clone().body?.getReader()
  } catch {
    return { kind: "", timeout: null }
  }
  if (!reader) return { kind: "", timeout: null }
  const decoder = new TextDecoder()
  let text = ""
  let timeout = null
  try {
    for (let i = 0; i < SNIFF_OPEN_MAX_CHARS; i += 1) {
      const first = i === 0
      const result = await readWithTimeout(reader, first ? firstChunkTimeoutMs : idleTimeoutMs, first)
      if (result.done) break
      text += typeof result.value === "string" ? result.value : decoder.decode(result.value, { stream: true })
      const kind = bodyKindOf(text)
      if (kind) return { kind, timeout: null }
      const limit = bodyMayBeOpenSse(text) ? SNIFF_OPEN_MAX_CHARS : SNIFF_MAX_CHARS
      if (text.length >= limit) break
    }
  } catch (error) {
    timeout = timeoutInfoOf(error)
  } finally {
    // tee 的另一支（原响应体）还没读完时，取消克隆支的 promise 不会 settle；
    // 不 await，避免嗅探超时或提前判型时被取消流程挂住。
    try {
      reader.cancel().catch(() => {})
    } catch {}
  }
  return { kind: bodyKindOf(text), timeout }
}

// readTextWithTimeout reads a cloned body with the same timeout contract as
// the stream transform; a stalled JSON body also ends in timeout instead of
// waiting forever.
async function readTextWithTimeout(res, { firstChunkTimeoutMs = 0, idleTimeoutMs = 0 } = {}) {
  let reader
  try {
    reader = res.clone().body?.getReader()
  } catch {
    return { text: null, timeout: null }
  }
  if (!reader) return { text: null, timeout: null }
  const decoder = new TextDecoder()
  let text = ""
  let timeout = null
  let failed = false
  try {
    for (let i = 0; ; i += 1) {
      const first = i === 0
      const result = await readWithTimeout(reader, first ? firstChunkTimeoutMs : idleTimeoutMs, first)
      if (result.done) {
        text += decoder.decode()
        break
      }
      text += typeof result.value === "string" ? result.value : decoder.decode(result.value, { stream: true })
    }
  } catch (error) {
    timeout = timeoutInfoOf(error)
    if (!timeout) failed = true
  } finally {
    // tee 的另一支（原响应体）还没读完时，取消克隆支的 promise 不会 settle；
    // 不 await，避免嗅探超时或提前判型时被取消流程挂住。
    try {
      reader.cancel().catch(() => {})
    } catch {}
  }
  return { text: failed ? null : text, timeout }
}

/**
 * 规范化一个成功的 200 响应：
 *   · SSE：事件级 model 统一写回公开 id + reasoning 双写 + [DONE] 补齐/停读 + 首包/空闲超时；
 *   · JSON：model 统一写回公开 id + reasoning 双写，未改动返回原 Response；
 *   · content-type 缺失或 text/plain 时先嗅探 JSON / SSE 再按上面处理（嗅探同样受超时约束）；
 *   · 其它 content-type 原样返回。
 */
export async function normalizeSuccessResponse(
  res,
  { requestedModel = "", errorModel = "", site = null, native = false, firstChunkTimeoutMs = 0, idleTimeoutMs = 0, onUsage = null } = {},
) {
  if (!res || !res.body) return res
  const target = typeof requestedModel === "string" ? canonicalModelIdOf(site, requestedModel.trim()) : ""
  // 流内超时 / 读取错误帧的模型归属：实际发往上游的 id（requestedModel 的 raw 形式）
  const frameModel = typeof errorModel === "string" && errorModel.trim() ? errorModel.trim() : target
  const contentType = res.headers.get("content-type") ?? ""
  let looksSse = /event-stream/i.test(contentType)
  let looksJson = !looksSse && /json/i.test(contentType)
  if (!looksSse && !looksJson && (!contentType || /^text\//i.test(contentType) || /octet-stream/i.test(contentType))) {
    const sniffed = await sniffBodyKind(res, { firstChunkTimeoutMs, idleTimeoutMs })
    if (sniffed.timeout) {
      cancelBodyQuietly(res.body)
      return timeoutFrameResponse(site, sniffed.timeout, frameModel)
    }
    if (sniffed.kind === "sse") looksSse = true
    else if (sniffed.kind === "json") looksJson = true
  }

  if (looksSse) {
    const headers = new Headers(res.headers)
    headers.delete("content-length")
    headers.delete("content-encoding")
    const opts = { site, labels: knownEchoLabelsOf(site), ...(typeof onUsage === "function" ? { onUsage } : {}) }
    const stream = transformSseStream(res.body, {
      transformEvent: (event) => rewriteSseEvent(event, target, opts),
      padDone: !native,
      firstChunkTimeoutMs,
      idleTimeoutMs,
      timeoutMode: native ? "error" : "sse",
      timeoutFrame: (kind, ms) => streamErrorFrame(site, kind, ms, { model: frameModel }),
      errorFrame: (error) => streamErrorFrame(site, error, 0, { model: frameModel }),
    })
    return new Response(stream, { status: res.status, statusText: res.statusText, headers })
  }

  if (!looksJson) return res
  // 响应 JSON 里没有任何可能相关的字段时直接返回原 Response，避免无谓解析大 JSON
  const read = await readTextWithTimeout(res, { firstChunkTimeoutMs, idleTimeoutMs })
  if (read.timeout) {
    cancelBodyQuietly(res.body)
    return timeoutFrameResponse(site, read.timeout, frameModel)
  }
  if (read.text == null) return res
  const text = read.text
  if (!maybeInteresting(text, { onUsage })) return res
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    return res
  }
  const opts = { site, labels: knownEchoLabelsOf(site), ...(typeof onUsage === "function" ? { onUsage } : {}) }
  if (!rewritePayload(payload, target, opts)) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(JSON.stringify(payload), { status: res.status, statusText: res.statusText, headers })
}
