// tests/echo-sse.test.mjs —— 成功响应 model 回声规则、SSE 行/事件保留、reasoning 双写与超时
import test from "node:test"
import assert from "node:assert/strict"
import { gunzipSync } from "node:zlib"

import {
  servedEchoModelFor,
  doubleWriteReasoning,
  rewritePayload,
  rewriteSseEvent,
  normalizeSuccessResponse,
  knownEchoLabelsOf,
} from "../src/echo-model.mjs"
import { transformSseStream, fetchWithFirstPacketTimeout, firstPacketTimeoutMs, streamIdleTimeoutMs } from "../src/sse-stream.mjs"
import { foldOpenAI } from "../src/openai-sse.mjs"
import { singleShotToSSE } from "../src/chat.mjs"
import { SITES } from "../src/sites.mjs"

const enc = new TextEncoder()

function streamOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? enc.encode(chunk) : chunk)
      controller.close()
    },
  })
}

async function textOf(res) {
  return typeof res.text === "function" ? res.text() : new Response(res).text()
}

function bodyTextOf(body) {
  if (typeof body === "string") return body
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    try {
      return gunzipSync(Buffer.from(body)).toString("utf8")
    } catch {
      return Buffer.from(body).toString("utf8")
    }
  }
  return ""
}

test("servedEchoModelFor：统一写回请求的公开 id，同值不改；非法输入 null（两区）", () => {
  const PUBLIC = "deepseek-v4.1-flash-1214"
  for (const site of [SITES.workbuddy, SITES["workbuddy-ai"]]) {
    const labels = knownEchoLabelsOf(site)
    // 完全相同 → 不需要改
    assert.equal(servedEchoModelFor(PUBLIC, PUBLIC, { site, labels }), null)
    // 旧 id 别名 / 静态表显示名回声 → 收敛回请求的公开 id
    assert.equal(servedEchoModelFor("deepseek-v4.1-flash", "deepseek-v4.1-flash", { site, labels }), PUBLIC)
    assert.equal(servedEchoModelFor("Deepseek-V4.1-Flash", "deepseek-v4.1-flash", { site, labels }), PUBLIC)
    assert.equal(servedEchoModelFor("deepseek-v4.1-flash", "Deepseek-V4.1-Flash", { site, labels }), "Deepseek-V4.1-Flash")
    // provider 前缀回声 → 收敛到公开 id
    assert.equal(servedEchoModelFor(`${site.id}/deepseek-v4.1-flash`, "deepseek-v4.1-flash", { site, labels }), PUBLIC)
    // 其他真实模型 / 未知 raw id / 空 model 也统一写回请求的公开 id
    assert.equal(servedEchoModelFor("deepseek-v4.1-flash-sg", "deepseek-v4.1-flash", { site, labels }), PUBLIC)
    assert.equal(servedEchoModelFor("glm-5.3", "deepseek-v4.1-flash", { site, labels }), PUBLIC)
    assert.equal(servedEchoModelFor("some-unknown-model", "deepseek-v4.1-flash", { site, labels }), PUBLIC)
    assert.equal(servedEchoModelFor("", "deepseek-v4.1-flash", { site, labels }), PUBLIC)
    assert.equal(servedEchoModelFor(123, "deepseek-v4.1-flash", { site, labels }), null)
    assert.equal(servedEchoModelFor("deepseek-v4.1-flash", "", { site, labels }), null)
    // 请求带 provider 前缀 → 写回裸公开 id
    assert.equal(servedEchoModelFor(`${site.id}/glm-5.3`, `${site.id}/glm-5.3`, { site, labels }), "glm-5.3")
    assert.equal(servedEchoModelFor("glm-5.3", `${site.id}/glm-5.3`, { site, labels }), null)
  }
})

test("doubleWriteReasoning：两个方向都补，已有内容不覆盖", () => {
  const a = { choices: [{ delta: { reasoning_content: "想" } }] }
  assert.equal(doubleWriteReasoning(a), true)
  assert.deepEqual(a.choices[0].delta, { reasoning_content: "想", reasoning: "想" })

  const b = { choices: [{ message: { reasoning: "think" } }] }
  assert.equal(doubleWriteReasoning(b), true)
  assert.deepEqual(b.choices[0].message, { reasoning: "think", reasoning_content: "think" })

  const c = { choices: [{ delta: { reasoning_content: "a", reasoning: "b" } }] }
  assert.equal(doubleWriteReasoning(c), false)
  assert.deepEqual(c.choices[0].delta, { reasoning_content: "a", reasoning: "b" })

  const d = { choices: [{ delta: { content: "hi" } }], model: "m" }
  assert.equal(doubleWriteReasoning(d), false)
})

test("rewritePayload / rewriteSseEvent：JSON 与 SSE 共用同一规则", () => {
  const PUBLIC = "deepseek-v4.1-flash-1214"
  const json = { model: "Deepseek-V4.1-Flash", choices: [{ message: { content: "ok", reasoning_content: "r" } }] }
  assert.equal(rewritePayload(json, "deepseek-v4.1-flash", { site: SITES.workbuddy }), true)
  assert.equal(json.model, PUBLIC)
  assert.equal(json.choices[0].message.reasoning, "r")

  const unknown = { model: "other-model", choices: [{ delta: { content: "x" } }] }
  assert.equal(rewritePayload(unknown, "deepseek-v4.1-flash", { site: SITES.workbuddy }), true)
  assert.equal(unknown.model, PUBLIC)

  const same = { model: PUBLIC, choices: [{ delta: { content: "x" } }] }
  assert.equal(rewritePayload(same, PUBLIC, { site: SITES.workbuddy }), false)

  const ev = { data: JSON.stringify({ model: "workbuddy/deepseek-v4.1-flash", choices: [{ delta: { reasoning: "t" } }] }) }
  const next = rewriteSseEvent(ev, "deepseek-v4.1-flash", { site: SITES.workbuddy })
  assert.ok(next)
  const parsed = JSON.parse(next)
  assert.equal(parsed.model, PUBLIC)
  assert.equal(parsed.choices[0].delta.reasoning_content, "t")
  assert.equal(rewriteSseEvent({ data: "[DONE]" }, "x", { site: SITES.workbuddy }), null)
  assert.equal(rewriteSseEvent({ data: "not json" }, "x", { site: SITES.workbuddy }), null)
})

test("JSON 成功响应：model 统一写回 / 双写才改写；未改动返回原 Response；删除 content-length", async () => {
  const site = SITES.workbuddy
  const PUBLIC = "deepseek-v4.1-flash-1214"
  const untouched = new Response(JSON.stringify({ model: PUBLIC, choices: [{ message: { content: "ok" } }] }), {
    status: 200,
    headers: { "content-type": "application/json", "content-length": "123" },
  })
  const same = await normalizeSuccessResponse(untouched, { requestedModel: PUBLIC, site })
  assert.equal(same, untouched)
  assert.equal(await same.text(), JSON.stringify({ model: PUBLIC, choices: [{ message: { content: "ok" } }] }))

  const otherReal = new Response(JSON.stringify({ model: "other-real-model", choices: [{ message: { content: "ok" } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
  const rewritten = await normalizeSuccessResponse(otherReal, { requestedModel: "deepseek-v4.1-flash", site })
  assert.notEqual(rewritten, otherReal)
  assert.equal((await rewritten.json()).model, PUBLIC)

  const echoed = new Response(
    JSON.stringify({ model: "Deepseek-V4.1-Flash", choices: [{ message: { role: "assistant", content: "hi", reasoning_content: "t" } }] }),
    { status: 200, headers: { "content-type": "application/json", "content-length": "999" } },
  )
  const out = await normalizeSuccessResponse(echoed, { requestedModel: "deepseek-v4.1-flash", site })
  assert.notEqual(out, echoed)
  assert.equal(out.status, 200)
  assert.equal(out.headers.get("content-length"), null)
  const body = await out.json()
  assert.equal(body.model, PUBLIC)
  assert.equal(body.choices[0].message.reasoning_content, "t")
  assert.equal(body.choices[0].message.reasoning, "t")
})

test("SSE 转换：跨 chunk 保留 LF/CRLF 与空行；未改动事件逐字节原样", async () => {
  const site = SITES.workbuddy
  const PUBLIC = "deepseek-v4.1-flash-1214"
  const input =
    ": keepalive\r\n\r\n" +
    `data: {"model":"${PUBLIC}","choices":[{"delta":{"content":"hi"}}]}\r\n\r\n` +
    "data: [DONE]\r\n\r\n"
  const bytes = enc.encode(input)
  const cut = 11
  const chunks = []
  for (let i = 0; i < bytes.length; i += cut) chunks.push(bytes.slice(i, i + cut))
  const res = await normalizeSuccessResponse(new Response(streamOf(chunks), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: PUBLIC,
    site,
  })
  assert.equal(await res.text(), input, "已与请求 id 一致的事件与 CRLF / 空行 / 注释必须原样")
})

test("SSE 转换：未知 model / 上游 raw id 每帧写回请求的公开 id（含 usage 帧）", async () => {
  const site = SITES["workbuddy-ai"]
  const NEW_ID = "deepseek-v4.1-flash-1214-sg"
  const OLD_ID = "deepseek-v4.1-flash-sg"
  const upstream =
    `data: {"model":"${OLD_ID}","choices":[{"delta":{"content":"hi"}}]}\n\n` +
    `data: {"model":"${OLD_ID}","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n` +
    "data: [DONE]\n\n"
  const res = await normalizeSuccessResponse(new Response(streamOf([upstream]), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: NEW_ID,
    site,
  })
  const frames = (await res.text()).split("\n\n").filter((f) => f.startsWith("data: {"))
  assert.equal(frames.length, 2)
  for (const frame of frames) assert.equal(JSON.parse(frame.slice(6)).model, NEW_ID)
})

test("usage 字段逐值保持不变：JSON 与 SSE 改写 model 时 usage 原样保留", async () => {
  const site = SITES["workbuddy-ai"]
  const NEW_ID = "deepseek-v4.1-flash-1214-sg"
  const OLD_ID = "deepseek-v4.1-flash-sg"
  const usage = {
    prompt_tokens: 1234,
    completion_tokens: 56,
    total_tokens: 1290,
    prompt_tokens_details: { cached_tokens: 900, audio_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 42, audio_tokens: 0 },
    cost: 0.00123,
  }
  const snapshot = structuredClone(usage)
  const assertUsageSame = (actual, label) => {
    assert.deepEqual(actual, snapshot, label)
    assert.equal(actual.prompt_tokens, 1234, `${label}.prompt_tokens`)
    assert.equal(actual.completion_tokens, 56, `${label}.completion_tokens`)
    assert.equal(actual.total_tokens, 1290, `${label}.total_tokens`)
    assert.equal(actual.prompt_tokens_details.cached_tokens, 900, `${label}.prompt_tokens_details.cached_tokens`)
    assert.equal(actual.prompt_tokens_details.audio_tokens, 0, `${label}.prompt_tokens_details.audio_tokens`)
    assert.equal(actual.completion_tokens_details.reasoning_tokens, 42, `${label}.completion_tokens_details.reasoning_tokens`)
    assert.equal(actual.completion_tokens_details.audio_tokens, 0, `${label}.completion_tokens_details.audio_tokens`)
    assert.equal(actual.cost, 0.00123, `${label}.cost`)
    assert.equal(JSON.stringify(actual), JSON.stringify(snapshot), `${label} serialization`)
  }

  // 非流式 JSON：model 与 reasoning 被改写，usage 逐值不变
  const payload = {
    model: OLD_ID,
    choices: [{ message: { role: "assistant", content: "ok", reasoning_content: "think" }, finish_reason: "stop" }],
    usage: structuredClone(usage),
  }
  assert.equal(rewritePayload(payload, NEW_ID, { site }), true)
  assert.equal(payload.model, NEW_ID)
  assert.equal(payload.choices[0].message.reasoning, "think")
  assertUsageSame(payload.usage, "json")

  // 流式 usage 帧：整帧 model 写回，usage 逐值不变
  const next = rewriteSseEvent({ data: JSON.stringify({ model: OLD_ID, choices: [], usage: structuredClone(usage) }) }, NEW_ID, { site })
  assert.ok(next)
  const parsed = JSON.parse(next)
  assert.equal(parsed.model, NEW_ID)
  assert.deepEqual(parsed.choices, [])
  assertUsageSame(parsed.usage, "sse")

  // 完整 SSE 读取路径（含 usage 帧）同样不改 usage
  const upstream =
    `data: ${JSON.stringify({ model: OLD_ID, choices: [{ delta: { content: "hi" } }] })}\n\n` +
    `data: ${JSON.stringify({ model: OLD_ID, choices: [], usage })}\n\n` +
    "data: [DONE]\n\n"
  const res = await normalizeSuccessResponse(new Response(streamOf([upstream]), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: NEW_ID,
    site,
  })
  const frames = (await res.text()).split("\n\n").filter((f) => f.startsWith("data: {"))
  assert.equal(frames.length, 2)
  const usageFrame = JSON.parse(frames[1].slice(6))
  assert.equal(usageFrame.model, NEW_ID)
  assertUsageSame(usageFrame.usage, "stream")

  // 非流式 JSON 完整路径：model 改写，usage 逐值不变
  const jsonRes = new Response(
    JSON.stringify({
      model: OLD_ID,
      choices: [{ message: { role: "assistant", content: "ok", reasoning_content: "think" }, finish_reason: "stop" }],
      usage: structuredClone(usage),
    }),
    { headers: { "content-type": "application/json" } },
  )
  const jsonOut = await normalizeSuccessResponse(jsonRes, { requestedModel: NEW_ID, site })
  const jsonBody = await jsonOut.json()
  assert.equal(jsonBody.model, NEW_ID)
  assert.equal(jsonBody.choices[0].message.reasoning, "think")
  assertUsageSame(jsonBody.usage, "json-response")
})

test("SSE 转换：未知 model 也写回请求 id，不泄漏 raw id", async () => {
  const site = SITES.workbuddy
  const PUBLIC = "deepseek-v4.1-flash-1214"
  const input = 'data: {"model":"some-other-model","choices":[{"delta":{"content":"hi"}}]}\n\n'
  const res = await normalizeSuccessResponse(new Response(streamOf([input]), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: "deepseek-v4.1-flash",
    site,
  })
  const out = await res.text()
  assert.equal(JSON.parse(out.split("\n\n")[0].slice(6)).model, PUBLIC)
  assert.ok(out.endsWith("data: [DONE]\n\n"))
})

test("content-type 缺失或 text/plain：JSON 与 SSE 的 model 也会写回公开 id", async () => {
  const site = SITES.workbuddy
  const jsonRes = new Response(JSON.stringify({ model: "raw-model", choices: [{ message: { content: "ok" } }] }), {
    headers: { "content-type": "text/plain" },
  })
  const outJson = await normalizeSuccessResponse(jsonRes, { requestedModel: "glm-5.3", site })
  assert.equal((await outJson.json()).model, "glm-5.3")

  const sseText = 'data: {"model":"raw-model","choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'
  const sseRes = new Response(streamOf([sseText]), { headers: {} })
  const outSse = await normalizeSuccessResponse(sseRes, { requestedModel: "glm-5.3", site })
  const frames = (await outSse.text()).split("\n\n").filter((f) => f.startsWith("data: {"))
  assert.equal(JSON.parse(frames[0].slice(6)).model, "glm-5.3")
})

test("content-type 缺失且 SSE 首帧 > 1024 字符、分两块到达：仍嗅探为 SSE 并归一 model", async () => {
  const site = SITES.workbuddy
  const longText = "x".repeat(1600)
  const dataLine = `data: ${JSON.stringify({ model: "raw-model", choices: [{ index: 0, delta: { content: longText } }] })}`
  const input = `${dataLine}\n\ndata: [DONE]\n\n`
  // 第一块超过 SNIFF_MAX_CHARS 且 JSON 未闭合；第二块补齐首帧与 [DONE]
  const cut = 1200
  assert.ok(cut > 1024 && cut < dataLine.length, "测试首块必须越过旧嗅探上限且仍未闭合")
  const res = await normalizeSuccessResponse(
    new Response(streamOf([input.slice(0, cut), input.slice(cut)]), { headers: {} }),
    { requestedModel: "glm-5.3", site },
  )
  const out = await res.text()
  const frame = out.split("\n\n").find((f) => f.startsWith("data: {"))
  assert.ok(frame, "首帧应被保留并改写")
  const payload = JSON.parse(frame.slice(6))
  assert.equal(payload.model, "glm-5.3")
  assert.equal(payload.choices[0].delta.content, longText)
  assert.equal(out.includes("raw-model"), false)
  assert.ok(out.endsWith("data: [DONE]\n\n"))
})

test("content-type 缺失且 SSE 首帧拆成超过 16 块：按字符上限嗅探仍归一 model", async () => {
  const site = SITES.workbuddy
  const longText = "y".repeat(1600)
  const input = `data: ${JSON.stringify({ model: "raw-model", choices: [{ index: 0, delta: { content: longText } }] })}\n\ndata: [DONE]\n\n`
  const chunks = []
  for (let i = 0; i < input.length; i += 20) chunks.push(input.slice(i, i + 20))
  assert.ok(chunks.length > 16, `测试必须超过旧 16 块上限，实际 ${chunks.length}`)
  const res = await normalizeSuccessResponse(new Response(streamOf(chunks), { headers: {} }), {
    requestedModel: "glm-5.3",
    site,
  })
  const out = await res.text()
  const frame = out.split("\n\n").find((f) => f.startsWith("data: {"))
  assert.ok(frame, "首帧应被保留并改写")
  assert.equal(JSON.parse(frame.slice(6)).model, "glm-5.3")
  assert.equal(out.includes("raw-model"), false)
  assert.ok(out.endsWith("data: [DONE]\n\n"))
})

test("bodyKindOf 收紧 SSE 判定：: 或 data: note 开头纯文本不判 SSE、不补 [DONE]；可解析 JSON data 与 [DONE] 仍按 SSE", async () => {
  const site = SITES.workbuddy
  const plainCases = [
    ["text/plain", ": 这是一段注释样式的纯文本\n第二行"],
    ["", ": note plain text starting with colon"],
    ["text/plain", "data: note 这只是普通文本，不是 SSE"],
    ["", "data: note without content-type\nnext line"],
    ["text/plain", "hello\n\ndata: note after blank line"],
    ["text/plain", "event: note\n\n没有 data 事件"],
    ["text/plain", 'data: {"model":"raw-model"'],
  ]
  for (const [contentType, body] of plainCases) {
    const headers = contentType ? { "content-type": contentType } : {}
    const res = new Response(streamOf([body]), { headers })
    const out = await normalizeSuccessResponse(res, { requestedModel: "glm-5.3", site })
    const text = await out.text()
    assert.equal(text, body, `${contentType || "no content-type"} 纯文本必须原样返回`)
    assert.equal(text.includes("data: [DONE]"), false, `${contentType || "no content-type"} 纯文本不能补 [DONE]`)
  }

  // data: [DONE] 仍按 SSE 处理，不重复补 [DONE]
  const doneOnly = "data: [DONE]\n\n"
  const doneRes = await normalizeSuccessResponse(new Response(streamOf([doneOnly]), { headers: {} }), {
    requestedModel: "glm-5.3",
    site,
  })
  assert.equal(await doneRes.text(), doneOnly)

  // event: + 可解析 JSON data 的组合仍按 SSE，model 写回公开 id
  const eventPrefixed =
    'event: message_start\ndata: {"model":"raw-model","choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'
  const eventRes = await normalizeSuccessResponse(new Response(streamOf([eventPrefixed]), { headers: { "content-type": "text/plain" } }), {
    requestedModel: "glm-5.3",
    site,
  })
  const out = await eventRes.text()
  const dataFrame = out.split("\n\n").find((frame) => frame.includes('"model"'))
  assert.ok(dataFrame, "SSE 帧应保留")
  const dataText = dataFrame.slice(dataFrame.indexOf("data:") + 5).trim()
  assert.equal(JSON.parse(dataText).model, "glm-5.3")
  assert.ok(out.endsWith("data: [DONE]\n\n"))
})

test("嗅探分支受首包/空闲超时约束，卡住时按超时返回 504 而不是无限读", async () => {
  const site = SITES.workbuddy

  // 无 content-type 且首包永远不返回 → 受 firstChunkTimeoutMs 约束
  const stalled = new Response(new ReadableStream({ start() {} }), { headers: {} })
  const started = Date.now()
  const out = await normalizeSuccessResponse(stalled, {
    requestedModel: "glm-5.3",
    site,
    firstChunkTimeoutMs: 20,
    idleTimeoutMs: 20,
  })
  assert.ok(Date.now() - started < 1000, "首包超时后不应继续等待")
  assert.equal(out.status, 504)
  const text = await out.text()
  assert.ok(text.includes('"code":"upstream_timeout"'))
  assert.ok(text.includes('"status":504'))

  // 来了无法判型的片段后卡住 → 受 idleTimeoutMs 约束
  const stalledAfterPrefix = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(enc.encode("   "))
      },
    }),
    { headers: { "content-type": "text/plain" } },
  )
  const started2 = Date.now()
  const out2 = await normalizeSuccessResponse(stalledAfterPrefix, {
    requestedModel: "glm-5.3",
    site,
    firstChunkTimeoutMs: 1000,
    idleTimeoutMs: 25,
  })
  assert.ok(Date.now() - started2 < 1000, "空闲超时后不应继续等待")
  assert.equal(out2.status, 504)
  assert.ok((await out2.text()).includes('"code":"upstream_timeout"'))

  // 嗅探已判为 JSON 后，读取 JSON 主体同样受空闲超时约束
  const jsonStalled = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(enc.encode('{"model":"raw"'))
      },
    }),
    { headers: { "content-type": "text/plain" } },
  )
  const started3 = Date.now()
  const out3 = await normalizeSuccessResponse(jsonStalled, {
    requestedModel: "glm-5.3",
    site,
    firstChunkTimeoutMs: 1000,
    idleTimeoutMs: 25,
  })
  assert.ok(Date.now() - started3 < 1000, "JSON 主体卡住也应超时")
  assert.equal(out3.status, 504)
})

test("SSE 转换：多行 data 按规范拼接后改写为单行，保留行尾风格与空行", async () => {
  const site = SITES.workbuddy
  const multi =
    "data: {\"model\": \"Deepseek-V4.1-Flash\",\r\n" +
    "data: \"choices\":[{\"delta\":{\"reasoning_content\":\"hm\"}}]}\r\n\r\n" +
    "data: [DONE]\r\n\r\n"
  const res = await normalizeSuccessResponse(new Response(streamOf([multi.slice(0, 30), multi.slice(30)]), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: "deepseek-v4.1-flash",
    site,
  })
  const out = await res.text()
  const frames = out.split("\r\n\r\n").filter(Boolean)
  assert.equal(frames.length, 2)
  assert.ok(frames[0].startsWith("data: {"))
  const payload = JSON.parse(frames[0].slice(6))
  assert.equal(payload.model, "deepseek-v4.1-flash-1214")
  assert.equal(payload.choices[0].delta.reasoning_content, "hm")
  assert.equal(payload.choices[0].delta.reasoning, "hm")
  assert.equal(frames[1], "data: [DONE]")
  assert.ok(out.endsWith("\r\n\r\n"))
})

test("SSE 转换：缺 [DONE] 补齐；收到 [DONE] 停读并取消上游", async () => {
  const site = SITES.workbuddy
  const noDone = 'data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"hi"}}]}\n\n'
  const res = await normalizeSuccessResponse(new Response(streamOf([noDone]), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: "deepseek-v4.1-flash",
    site,
  })
  const out = await res.text()
  assert.ok(out.endsWith("\n\ndata: [DONE]\n\n"))
  assert.equal(out.split("data: [DONE]").length - 1, 1)

  let cancelled = false
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode('data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"hi"}}]}\n\n'))
      controller.enqueue(enc.encode("data: [DONE]\n\n"))
      controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"after-done"}}]}\n\n'))
    },
    cancel() {
      cancelled = true
    },
  })
  const res2 = await normalizeSuccessResponse(new Response(stream, { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: "deepseek-v4.1-flash",
    site,
  })
  const out2 = await res2.text()
  assert.equal(out2.includes("after-done"), false)
  assert.equal(cancelled, true)
  assert.ok(out2.endsWith("data: [DONE]\n\n"))
})

test("SSE 转换：reasoning 两个方向都双写；原生 Messages 流（native）不补 [DONE] 且逐字节不变", async () => {
  const site = SITES.workbuddy
  const reasoningStream =
    'data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"reasoning":"from-reasoning"}}]}\n\n' +
    'data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"reasoning_content":"from-content"}}]}\n\n' +
    "data: [DONE]\n\n"
  const res = await normalizeSuccessResponse(new Response(streamOf([reasoningStream]), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: "deepseek-v4.1-flash",
    site,
  })
  const frames = (await res.text()).split("\n\n").filter((f) => f.startsWith("data: {"))
  const deltas = frames.map((f) => JSON.parse(f.slice(6)).choices[0].delta)
  assert.equal(deltas[0].reasoning, "from-reasoning")
  assert.equal(deltas[0].reasoning_content, "from-reasoning")
  assert.equal(deltas[1].reasoning_content, "from-content")
  assert.equal(deltas[1].reasoning, "from-content")

  const nativeSse = 'event: message_start\ndata: {"type":"message_start","message":{"id":"m1"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'
  const nativeRes = await normalizeSuccessResponse(new Response(streamOf([nativeSse]), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: "claude-opus-5.5",
    site,
    native: true,
  })
  assert.equal(await nativeRes.text(), nativeSse)
})

test("原生 Messages 流：message_start 的 message.model 写回公开 id，其余帧原样", async () => {
  const site = SITES.workbuddy
  const upstream =
    'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","model":"claude-opus-4.8-1m"}}\n\n' +
    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
  const res = await normalizeSuccessResponse(new Response(streamOf([upstream]), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: "claude-opus-5.5",
    site,
    native: true,
  })
  const out = await res.text()
  const [first] = out.split("\n\n")
  assert.ok(first.includes("event: message_start"))
  const payload = JSON.parse(first.slice(first.indexOf("data: ") + 6))
  assert.equal(payload.message.model, "claude-opus-5.5")
  assert.ok(out.endsWith('event: message_stop\ndata: {"type":"message_stop"}\n\n'))
})

test("SSE 超时：首包/空闲超时输出带 status/code 的错误帧并补 [DONE]；native 抛 TimeoutError", async () => {
  const stalled = () => new ReadableStream({ start() {} })
  const outRes = new Response(
    transformSseStream(stalled(), {
      firstChunkTimeoutMs: 20,
      idleTimeoutMs: 20,
      padDone: true,
      timeoutFrame: (kind, ms) => ({ error: { message: `timeout ${kind} ${ms}`, type: "upstream_error", code: "upstream_timeout", status: 504 } }),
    }),
    { headers: { "content-type": "text/event-stream" } },
  )
  const text = await outRes.text()
  assert.ok(text.includes('"code":"upstream_timeout"'))
  assert.ok(text.includes('"status":504'))
  assert.ok(text.includes("stream_first_chunk_timeout"))
  assert.ok(text.endsWith("data: [DONE]\n\n"))

  // 空闲超时：先来一帧，再卡住
  let push
  const partial = new ReadableStream({ start: (c) => (push = c) })
  const idleRes = new Response(
    transformSseStream(partial, {
      firstChunkTimeoutMs: 200,
      idleTimeoutMs: 25,
      padDone: true,
      timeoutFrame: (kind, ms) => ({ error: { message: `idle ${kind} ${ms}`, type: "upstream_error", code: "upstream_timeout", status: 504 } }),
    }),
    { headers: { "content-type": "text/event-stream" } },
  )
  push.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"x"}}]}\n\n'))
  const idleText = await idleRes.text()
  assert.ok(idleText.includes('"content":"x"'))
  assert.ok(idleText.includes("stream_idle_timeout"))
  assert.ok(idleText.endsWith("data: [DONE]\n\n"))

  const native = new Response(
    transformSseStream(stalled(), { firstChunkTimeoutMs: 20, timeoutMode: "error" }),
  )
  await assert.rejects(() => native.text(), (e) => e?.name === "TimeoutError" && e?.code === "stream_first_chunk_timeout")
})

test("fetchWithFirstPacketTimeout：正常返回、超时抛 TimeoutError、调用方 abort 抛 AbortError", async () => {
  const ok = await fetchWithFirstPacketTimeout(async () => new Response("ok"), "https://x", {}, 100)
  assert.equal(await ok.text(), "ok")

  await assert.rejects(
    () =>
      fetchWithFirstPacketTimeout(
        (_u, init) =>
          new Promise((_, reject) => {
            init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
          }),
        "https://x",
        {},
        15,
      ),
    (e) => e?.name === "TimeoutError" && e?.code === "upstream_timeout",
  )

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () =>
      fetchWithFirstPacketTimeout(
        (_u, init) =>
          new Promise((_, reject) => {
            if (init.signal?.aborted) reject(init.signal.reason)
          }),
        "https://x",
        {},
        100,
        { signal: controller.signal },
      ),
    (e) => e?.name === "AbortError",
  )
})

test("loader 两区：SSE model 显示名回声重写、reasoning 双写、缺 [DONE] 补齐", async () => {
  const { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin } = await import("../index.mjs")
  for (const [plugin, site] of [
    [WorkBuddyAuthPlugin, SITES.workbuddy],
    [WorkBuddyAIAuthPlugin, SITES["workbuddy-ai"]],
  ]) {
    const upstream =
      'data: {"model":"Deepseek-V4.1-Flash","choices":[{"index":0,"delta":{"reasoning_content":"think"}}]}\n\n' +
      'data: {"model":"Deepseek-V4.1-Flash","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n'
    const original = globalThis.fetch
    globalThis.fetch = async () => new Response(streamOf([upstream.slice(0, 23), upstream.slice(23)]), { headers: { "content-type": "text/event-stream" } })
    try {
      const hooks = await plugin({ client: {} })
      const opts = await hooks.auth.loader(async () => ({
        type: "oauth",
        access: "access-token",
        refresh: "refresh-token",
        uid: "u-echo",
        domain: new URL(site.webBase).host,
        expires: Date.now() + 3600_000,
      }))
      const res = await opts.fetch(`${site.endpoint}/v2/chat/completions`, {
        method: "POST",
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          reasoning_effort: "low",
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      })
      assert.equal(res.status, 200)
      const out = await res.text()
      const frames = out.split("\n\n").filter((f) => f.startsWith("data: {"))
      const first = JSON.parse(frames[0].slice(6))
      assert.equal(first.model, "deepseek-v4.1-flash-1214")
      assert.equal(first.choices[0].delta.reasoning_content, "think")
      assert.equal(first.choices[0].delta.reasoning, "think")
      assert.equal(JSON.parse(frames[1].slice(6)).model, "deepseek-v4.1-flash-1214")
      assert.ok(out.endsWith("data: [DONE]\n\n"))
    } finally {
      globalThis.fetch = original
    }
  }
})

test("loader：未知 model 也写回请求的公开 id，不泄漏 raw id", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  const site = SITES.workbuddy
  const upstream =
    'data: {"model":"some-other-model","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n' +
    "data: [DONE]\n\n"
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response(streamOf([upstream]), { headers: { "content-type": "text/event-stream" } })
  try {
    const hooks = await WorkBuddyAuthPlugin({ client: {} })
    const opts = await hooks.auth.loader(async () => ({
      type: "oauth",
      access: "access-token",
      refresh: "refresh-token",
      uid: "u-echo-unknown",
      domain: new URL(site.webBase).host,
      expires: Date.now() + 3600_000,
    }))
    const res = await opts.fetch(`${site.endpoint}/v2/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        reasoning_effort: "low",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    })
    const out = await res.text()
    const frames = out.split("\n\n").filter((f) => f.startsWith("data: {"))
    assert.equal(JSON.parse(frames[0].slice(6)).model, "deepseek-v4.1-flash-1214")
    assert.equal(out.includes("some-other-model"), false)
  } finally {
    globalThis.fetch = original
  }
})

test("loader 流式：映射的 raw id 每帧写回公开 id，出站仍发上游 id", async () => {
  const { WorkBuddyAIAuthPlugin } = await import("../index.mjs")
  const site = SITES["workbuddy-ai"]
  const NEW_ID = "deepseek-v4.1-flash-1214-sg"
  const OLD_ID = "deepseek-v4.1-flash-sg"
  const sent = []
  const upstream =
    `data: {"model":"${OLD_ID}","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n` +
    `data: {"model":"${OLD_ID}","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":2}}\n\n` +
    "data: [DONE]\n\n"
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/v3/config")) return new Response("{}", { status: 500 })
    sent.push(JSON.parse(bodyTextOf(init?.body)))
    return new Response(streamOf([upstream]), { headers: { "content-type": "text/event-stream" } })
  }
  try {
    const hooks = await WorkBuddyAIAuthPlugin({ client: {} })
    const opts = await hooks.auth.loader(async () => ({
      type: "oauth",
      access: "access-token",
      refresh: "refresh-token",
      uid: "u-echo-mapped",
      domain: new URL(site.webBase).host,
      expires: Date.now() + 3600_000,
    }))
    const res = await opts.fetch(`${site.endpoint}/v2/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: NEW_ID,
        reasoning_effort: "high",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    })
    assert.equal(sent[0].model, OLD_ID)
    const out = await res.text()
    const frames = out.split("\n\n").filter((f) => f.startsWith("data: {"))
    assert.equal(frames.length, 2)
    for (const frame of frames) assert.equal(JSON.parse(frame.slice(6)).model, NEW_ID)
    assert.equal(out.includes(OLD_ID), false)
  } finally {
    globalThis.fetch = original
  }
})

test("loader native bytes：仍提取请求 model，message.model 写回公开 id", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  const site = SITES.workbuddy
  const upstream =
    'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","model":"claude-opus-4.8-1m"}}\n\n' +
    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response(streamOf([upstream]), { headers: { "content-type": "text/event-stream" } })
  try {
    const hooks = await WorkBuddyAuthPlugin({ client: {} })
    const opts = await hooks.auth.loader(async () => ({
      type: "oauth",
      access: "access-token",
      refresh: "refresh-token",
      uid: "u-echo-native-bytes",
      domain: new URL(site.webBase).host,
      expires: Date.now() + 3600_000,
    }))
    const body = enc.encode(JSON.stringify({ model: "claude-opus-5.5", stream: true, messages: [{ role: "user", content: "hi" }] }))
    const res = await opts.fetch(`${site.endpoint}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    })
    assert.equal(res.status, 200)
    const text = await res.text()
    const [first] = text.split("\n\n")
    const payload = JSON.parse(first.slice(first.indexOf("data: ") + 6))
    assert.equal(payload.message.model, "claude-opus-5.5")
  } finally {
    globalThis.fetch = original
  }
})

test("loader：请求带 provider 前缀时回声写回裸公开 id", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  const site = SITES.workbuddy
  const upstream = 'data: {"model":"glm-5.3","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
  const sent = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/v3/config")) return new Response("{}", { status: 500 })
    sent.push(JSON.parse(bodyTextOf(init?.body)))
    return new Response(streamOf([upstream]), { headers: { "content-type": "text/event-stream" } })
  }
  try {
    const hooks = await WorkBuddyAuthPlugin({ client: {} })
    const opts = await hooks.auth.loader(async () => ({
      type: "oauth",
      access: "access-token",
      refresh: "refresh-token",
      uid: "u-echo-prefix",
      domain: new URL(site.webBase).host,
      expires: Date.now() + 3600_000,
    }))
    const res = await opts.fetch(`${site.endpoint}/v2/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "workbuddy/glm-5.3",
        reasoning_effort: "low",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    })
    assert.equal(sent[0].model, "glm-5.3")
    const out = await res.text()
    const first = out.split("\n\n").find((f) => f.startsWith("data: {"))
    assert.equal(JSON.parse(first.slice(6)).model, "glm-5.3")
  } finally {
    globalThis.fetch = original
  }
})

test("openai-sse foldOpenAI / chat singleShotToSSE：reasoning 双写", async () => {
  const completion = await foldOpenAI([
    { id: "c1", model: "m", choices: [{ index: 0, delta: { reasoning: "think" } }] },
    { choices: [{ index: 0, delta: { content: "hi" } }] },
  ])
  assert.equal(completion.choices[0].message.reasoning_content, "think")
  assert.equal(completion.choices[0].message.reasoning, "think")

  const sse = singleShotToSSE({ model: "m", text: "hi", reasoning: "think" })
  const text = await sse.text()
  const delta = JSON.parse(text.split("\n\n").find((f) => f.includes("reasoning")).slice(6))
  assert.equal(delta.choices[0].delta.reasoning, "think")
  assert.equal(delta.choices[0].delta.reasoning_content, "think")
})

test("超时环境变量默认值与读取", () => {
  const oldA = process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS
  const oldB = process.env.WORKBUDDY_STREAM_IDLE_TIMEOUT_MS
  delete process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS
  delete process.env.WORKBUDDY_STREAM_IDLE_TIMEOUT_MS
  try {
    assert.equal(firstPacketTimeoutMs(), 60_000)
    assert.equal(streamIdleTimeoutMs(), 120_000)
    process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS = "1234"
    process.env.WORKBUDDY_STREAM_IDLE_TIMEOUT_MS = "5678"
    assert.equal(firstPacketTimeoutMs(), 1_234)
    assert.equal(streamIdleTimeoutMs(), 5_678)
    process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS = "bad"
    assert.equal(firstPacketTimeoutMs(), 60_000)
  } finally {
    if (oldA === undefined) delete process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS
    else process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS = oldA
    if (oldB === undefined) delete process.env.WORKBUDDY_STREAM_IDLE_TIMEOUT_MS
    else process.env.WORKBUDDY_STREAM_IDLE_TIMEOUT_MS = oldB
  }
})
