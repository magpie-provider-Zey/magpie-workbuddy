// src/sse-stream.mjs —— 逐事件/逐行的 SSE 流转换与超时
//
// 只做流协议层的事，不改业务语义：
//   · 按事件缓冲（空行分隔），跨 chunk 切开的行/CRLF 都能拼回来；
//   · 未命中的事件、LF/CRLF、空行、注释、多行 data 原样逐字节输出；
//   · 多行 data 按 SSE 规范用 \n 拼成一份 payload 交给 transformEvent，
//     改写后输出单行 data；不改写时保留原样（包括多行）；
//   · 收到 data: [DONE] 后停止读取并取消上游 reader；
//   · padDone=true 时，上游在 EOF 前没给 [DONE] 就补一个；
//   · 首包 / 空闲超时：sse 模式发一个带 status 的错误帧并补 [DONE] 后关闭；
//     error 模式把 TimeoutError 交给下游（Anthropic Messages 等非 OpenAI 流用它）。
// transformEvent(event) 返回 null/undefined（不改）或字符串（新 data payload）。

import { redactText } from "./redact.mjs"

export const DEFAULT_FIRST_PACKET_TIMEOUT_MS = 60_000
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 120_000

function envNumber(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

export function firstPacketTimeoutMs(env = process.env) {
  return envNumber("WORKBUDDY_FIRST_PACKET_TIMEOUT_MS", DEFAULT_FIRST_PACKET_TIMEOUT_MS)
}

export function streamIdleTimeoutMs(env = process.env) {
  return envNumber("WORKBUDDY_STREAM_IDLE_TIMEOUT_MS", DEFAULT_STREAM_IDLE_TIMEOUT_MS)
}

export function isDoneLine(line) {
  return typeof line === "string" && /^\s*data:\s*\[DONE\]\s*$/.test(line)
}

function timeoutError(code, timeoutMs, firstChunk) {
  const seconds = Math.max(1, Math.round(Number(timeoutMs || 0) / 1000))
  const error = new Error(
    firstChunk ? `等待上游流式首包超时（${seconds} 秒）` : `上游流式响应空闲超时（${seconds} 秒没有新数据）`,
  )
  error.name = "TimeoutError"
  error.code = code
  error.status = 504
  error.timeoutMs = timeoutMs
  error.firstChunk = Boolean(firstChunk)
  return error
}

function defaultErrorFrame(error) {
  return {
    error: {
      message: redactText(error?.message ?? error ?? "流式响应读取失败"),
      type: "upstream_error",
      code: "upstream_error",
      status: 502,
    },
  }
}

/**
 * 把 fetch 的响应头等待限制在 timeoutMs 内（首包超时）。
 * 超时抛 name=TimeoutError/code=upstream_timeout；调用方 abort 抛 AbortError。
 */
export async function fetchWithFirstPacketTimeout(fetchImpl, url, init = {}, timeoutMs = 0, { signal } = {}) {
  const numeric = Number(timeoutMs)
  const callerSignal = signal ?? init?.signal
  if (!(numeric > 0)) return fetchImpl(url, init)

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    const error = new Error(`等待上游响应首包超时（${Math.max(1, Math.round(numeric / 1000))} 秒）`)
    error.name = "TimeoutError"
    error.code = "upstream_timeout"
    controller.abort(error)
  }, numeric)

  let combined = controller.signal
  if (callerSignal) {
    combined = typeof AbortSignal.any === "function" ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal
  }
  try {
    return await fetchImpl(url, { ...init, signal: combined })
  } catch (error) {
    if (timedOut) {
      const timeout = new Error(`等待上游响应首包超时（${Math.max(1, Math.round(numeric / 1000))} 秒）`)
      timeout.name = "TimeoutError"
      timeout.code = "upstream_timeout"
      timeout.status = 504
      throw timeout
    }
    if (callerSignal?.aborted) {
      if (callerSignal.reason instanceof Error) throw callerSignal.reason
      throw new DOMException("The operation was aborted.", "AbortError")
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 事件级 SSE 转换器。
 * @param {ReadableStream} body
 * @param {{
 *   transformEvent?: ((event: { name: string, data: string, prefix: string, lineEnding: string }) => string | null | undefined) | null,
 *   padDone?: boolean,
 *   firstChunkTimeoutMs?: number,
 *   idleTimeoutMs?: number,
 *   timeoutMode?: "sse" | "error",
 *   timeoutFrame?: ((kind: string, timeoutMs: number) => object | string) | null,
 *   errorFrame?: ((error: unknown) => object | string) | null,
 *   stripBom?: boolean,
 * }} [options]
 */
export function transformSseStream(body, options = {}) {
  const {
    transformEvent = null,
    padDone = false,
    firstChunkTimeoutMs = 0,
    idleTimeoutMs = 0,
    timeoutMode = "sse",
    timeoutFrame = null,
    errorFrame = null,
    stripBom = true,
  } = options

  const reader = body.getReader()
  const decoder = new TextDecoder("utf-8")
  const encoder = new TextEncoder()
  let buffer = ""
  let pending = []
  let sawDone = false
  let started = false
  let closed = false
  let bomChecked = false
  let outputTail = ""
  let newline = "\n"

  function emit(controller, text) {
    if (!text || closed) return
    controller.enqueue(encoder.encode(text))
    outputTail = (outputTail + text).slice(-8)
  }

  function boundary() {
    if (!outputTail) return ""
    if (outputTail.endsWith("\n\n") || outputTail.endsWith("\r\n\r\n")) return ""
    if (outputTail.endsWith("\n")) return newline
    return newline + newline
  }

  function rawOf(lines) {
    return lines.map((l) => l.line + l.ending).join("")
  }

  function frameText(frame) {
    if (typeof frame === "string") return frame
    return `data: ${JSON.stringify(frame)}`
  }

  function finishWithFrame(controller, frame, { done = padDone } = {}) {
    if (closed) return
    const nl = newline
    let text = boundary() + frameText(frame) + nl + nl
    if (done) text += `data: [DONE]${nl}${nl}`
    emit(controller, text)
    closed = true
    try {
      controller.close()
    } catch {}
    return reader.cancel().catch(() => {})
  }

  function dispatch(controller, blankEnding) {
    if (!pending.length) {
      emit(controller, blankEnding)
      return false
    }
    const lines = pending
    pending = []
    const dataLines = lines.filter((l) => /^data(?::|$)/.test(l.line))
    const event = {
      name: "",
      data: "",
      prefix: "data: ",
      lineEnding: lines[0]?.ending || newline,
    }
    if (dataLines.length) {
      const values = dataLines.map((l) => {
        const m = /^(data:)([ \t]?)(.*)$/.exec(l.line)
        return m ? m[3] : l.line.slice(5)
      })
      event.data = values.join("\n")
      const first = /^(data:[ \t]?)/.exec(dataLines[0].line)
      if (first) event.prefix = first[1]
      event.lineEnding = dataLines[0].ending || newline
    }
    const eventFields = lines.filter((l) => /^event(?::|$)/.test(l.line))
    if (eventFields.length) event.name = eventFields[0].line.replace(/^event:\s?/, "")

    let replacement = null
    if (typeof transformEvent === "function" && dataLines.length) {
      try {
        const next = transformEvent(event)
        if (typeof next === "string" && next !== event.data) replacement = next
      } catch {
        replacement = null
      }
    }

    let out = rawOf(lines) + blankEnding
    let dataAfter = event.data
    if (replacement !== null) {
      dataAfter = replacement
      const dataEnding = event.lineEnding || newline
      const kept = lines.filter((l) => !/^data(?::|$)/.test(l.line))
      const keptText = kept.map((l) => l.line + l.ending).join("")
      out = `${keptText}${event.prefix}${replacement}${dataEnding}${blankEnding}`
    }
    emit(controller, out)
    if (String(dataAfter).trim() === "[DONE]") {
      sawDone = true
      closed = true
      try {
        controller.close()
      } catch {}
      return true
    }
    return false
  }

  async function readNext() {
    const isFirst = !started
    const ms = isFirst ? firstChunkTimeoutMs : idleTimeoutMs
    if (!(ms > 0)) return reader.read()
    let timer
    try {
      const result = await Promise.race([
        reader.read(),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ timedOut: true }), ms)
        }),
      ])
      if (result?.timedOut) {
        throw timeoutError(isFirst ? "stream_first_chunk_timeout" : "stream_idle_timeout", ms, isFirst)
      }
      return result
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async function pump(controller) {
    try {
      for (;;) {
        if (closed) return
        const cut = buffer.indexOf("\n")
        if (cut >= 0) {
          let raw = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 1)
          let ending = "\n"
          if (raw.endsWith("\r")) {
            raw = raw.slice(0, -1)
            ending = "\r\n"
          }
          if (!bomChecked) {
            bomChecked = true
            if (stripBom && raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1)
          }
          if (raw.length) newline = ending
          if (raw === "") {
            if (dispatch(controller, ending)) {
              await reader.cancel().catch(() => {})
              return
            }
          } else {
            pending.push({ line: raw, ending })
          }
          continue
        }

        let result
        try {
          result = await readNext()
        } catch (error) {
          const isTimeout = error?.name === "TimeoutError"
          if (timeoutMode === "error") {
            closed = true
            try {
              controller.error(error)
            } catch {}
            reader.cancel().catch(() => {})
            return
          }
          const frame = isTimeout
            ? timeoutFrame?.(error.code, error.timeoutMs ?? 0) ?? {
                error: {
                  message: redactText(error?.message ?? "上游流式响应超时"),
                  type: "upstream_error",
                  code: "upstream_timeout",
                  status: 504,
                },
              }
            : errorFrame?.(error) ?? defaultErrorFrame(error)
          await finishWithFrame(controller, frame)
          return
        }

        if (result.done) {
          buffer += decoder.decode()
          if (buffer) {
            let raw = buffer
            buffer = ""
            if (!bomChecked) {
              bomChecked = true
              if (stripBom && raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1)
            }
            pending.push({ line: raw, ending: "" })
          }
          if (pending.length) {
            if (dispatch(controller, "")) return
          }
          if (padDone && !sawDone) {
            const nl = newline
            emit(controller, `${boundary()}data: [DONE]${nl}${nl}`)
            sawDone = true
          }
          closed = true
          try {
            controller.close()
          } catch {}
          return
        }

        started = true
        let text
        if (typeof result.value === "string") {
          text = result.value
        } else {
          text = decoder.decode(result.value, { stream: true })
        }
        if (!bomChecked && text.length > 0) {
          bomChecked = true
          if (stripBom && text.charCodeAt(0) === 0xfeff) text = text.slice(1)
        }
        buffer += text
      }
    } catch (error) {
      if (closed) return
      if (timeoutMode === "error") {
        closed = true
        try {
          controller.error(error)
        } catch {}
        return
      }
      const frame = errorFrame?.(error) ?? defaultErrorFrame(error)
      await finishWithFrame(controller, frame)
    }
  }

  return new ReadableStream({
    start(controller) {
      pump(controller).catch((error) => {
        if (!closed) {
          closed = true
          try {
            controller.error(error)
          } catch {}
        }
      })
    },
    cancel(reason) {
      closed = true
      return reader.cancel(reason).catch(() => {})
    },
  })
}
