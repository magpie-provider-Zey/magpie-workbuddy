// tests/echo-sse.test.mjs —— 成功响应 model 回声规则、SSE 行/事件保留、reasoning 双写与超时
import test from "node:test"
import assert from "node:assert/strict"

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

test("servedEchoModelFor：只重写等价 / 已知回声，未知与其他真实模型透传（两区）", () => {
  for (const site of [SITES.workbuddy, SITES["workbuddy-ai"]]) {
    const labels = knownEchoLabelsOf(site)
    // 完全相同 → 不需要改
    assert.equal(servedEchoModelFor("deepseek-v4.1-flash", "deepseek-v4.1-flash", { site, labels }), null)
    // 站点静态表的显示名回声 → 收敛回请求 id
    assert.equal(servedEchoModelFor("Deepseek-V4.1-Flash", "deepseek-v4.1-flash", { site, labels }), "deepseek-v4.1-flash")
    assert.equal(servedEchoModelFor("deepseek-v4.1-flash", "Deepseek-V4.1-Flash", { site, labels }), "Deepseek-V4.1-Flash")
    // provider 前缀回声 → 收敛到请求值
    assert.equal(servedEchoModelFor(`${site.id}/deepseek-v4.1-flash`, "deepseek-v4.1-flash", { site, labels }), "deepseek-v4.1-flash")
    // 其他真实模型（同家族 -sg 也不行）与未知值 → 原样透传
    assert.equal(servedEchoModelFor("deepseek-v4.1-flash-sg", "deepseek-v4.1-flash", { site, labels }), null)
    assert.equal(servedEchoModelFor("glm-5.3", "deepseek-v4.1-flash", { site, labels }), null)
    assert.equal(servedEchoModelFor("some-unknown-model", "deepseek-v4.1-flash", { site, labels }), null)
    assert.equal(servedEchoModelFor(123, "deepseek-v4.1-flash", { site, labels }), null)
    assert.equal(servedEchoModelFor("deepseek-v4.1-flash", "", { site, labels }), null)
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
  const json = { model: "Deepseek-V4.1-Flash", choices: [{ message: { content: "ok", reasoning_content: "r" } }] }
  assert.equal(rewritePayload(json, "deepseek-v4.1-flash", { site: SITES.workbuddy }), true)
  assert.equal(json.model, "deepseek-v4.1-flash")
  assert.equal(json.choices[0].message.reasoning, "r")

  const unknown = { model: "other-model", choices: [{ delta: { content: "x" } }] }
  assert.equal(rewritePayload(unknown, "deepseek-v4.1-flash", { site: SITES.workbuddy }), false)
  assert.equal(unknown.model, "other-model")

  const ev = { data: JSON.stringify({ model: "workbuddy/deepseek-v4.1-flash", choices: [{ delta: { reasoning: "t" } }] }) }
  const next = rewriteSseEvent(ev, "deepseek-v4.1-flash", { site: SITES.workbuddy })
  assert.ok(next)
  const parsed = JSON.parse(next)
  assert.equal(parsed.model, "deepseek-v4.1-flash")
  assert.equal(parsed.choices[0].delta.reasoning_content, "t")
  assert.equal(rewriteSseEvent({ data: "[DONE]" }, "x", { site: SITES.workbuddy }), null)
  assert.equal(rewriteSseEvent({ data: "not json" }, "x", { site: SITES.workbuddy }), null)
})

test("JSON 成功响应：命中回声/双写才改写；未命中返回原 Response；删除 content-length", async () => {
  const site = SITES.workbuddy
  const untouched = new Response(JSON.stringify({ model: "other-real-model", choices: [{ message: { content: "ok" } }] }), {
    status: 200,
    headers: { "content-type": "application/json", "content-length": "123" },
  })
  const same = await normalizeSuccessResponse(untouched, { requestedModel: "deepseek-v4.1-flash", site })
  assert.equal(same, untouched)
  assert.equal(await same.text(), JSON.stringify({ model: "other-real-model", choices: [{ message: { content: "ok" } }] }))

  const echoed = new Response(
    JSON.stringify({ model: "Deepseek-V4.1-Flash", choices: [{ message: { role: "assistant", content: "hi", reasoning_content: "t" } }] }),
    { status: 200, headers: { "content-type": "application/json", "content-length": "999" } },
  )
  const out = await normalizeSuccessResponse(echoed, { requestedModel: "deepseek-v4.1-flash", site })
  assert.notEqual(out, echoed)
  assert.equal(out.status, 200)
  assert.equal(out.headers.get("content-length"), null)
  const body = await out.json()
  assert.equal(body.model, "deepseek-v4.1-flash")
  assert.equal(body.choices[0].message.reasoning_content, "t")
  assert.equal(body.choices[0].message.reasoning, "t")
})

test("SSE 转换：跨 chunk 保留 LF/CRLF 与空行；未命中事件逐字节原样", async () => {
  const site = SITES.workbuddy
  const input =
    ": keepalive\r\n\r\n" +
    'data: {"model":"other-real-model","choices":[{"delta":{"content":"hi"}}]}\r\n\r\n' +
    "data: [DONE]\r\n\r\n"
  const bytes = enc.encode(input)
  const cut = 11
  const chunks = []
  for (let i = 0; i < bytes.length; i += cut) chunks.push(bytes.slice(i, i + cut))
  const res = await normalizeSuccessResponse(new Response(streamOf(chunks), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: "deepseek-v4.1-flash",
    site,
  })
  assert.equal(await res.text(), input, "未知 model 的事件与 CRLF / 空行 / 注释必须原样")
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
  assert.equal(payload.model, "deepseek-v4.1-flash")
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
      assert.equal(first.model, "deepseek-v4.1-flash")
      assert.equal(first.choices[0].delta.reasoning_content, "think")
      assert.equal(first.choices[0].delta.reasoning, "think")
      assert.equal(JSON.parse(frames[1].slice(6)).model, "deepseek-v4.1-flash")
      assert.ok(out.endsWith("data: [DONE]\n\n"))
    } finally {
      globalThis.fetch = original
    }
  }
})

test("loader：未知 model 原样透传（让 magpie 看出换模型）", async () => {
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
    assert.equal(await res.text(), upstream)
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
