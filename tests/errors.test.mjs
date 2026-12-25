// tests/errors.test.mjs —— 错误分类、中文 hint、429 Retry-After / 冷却、超时与中止
import test from "node:test"
import assert from "node:assert/strict"

import {
  CODES,
  HINTS,
  KIND_HEADER,
  parseRetryAfter,
  retryAfterMsOf,
  classifyUpstream,
  classifyResponse,
  cooldownResponse,
  timeoutResponse,
  abortResponse,
  streamErrorFrame,
  annotateErrorText,
} from "../src/errors.mjs"
import { createRequestGate } from "../src/request-gate.mjs"
import { _internal } from "../src/workbuddy/runtime.mjs"

const { fresh, SITES } = _internal

test("parseRetryAfter：秒、HTTP 日期、非法值与上限", () => {
  const now = () => Date.parse("2026-12-17T10:00:00Z")
  assert.equal(parseRetryAfter("120", now), 120_000)
  assert.equal(parseRetryAfter("1.5", now), 1_500)
  assert.equal(parseRetryAfter("0", now), 0)
  assert.equal(parseRetryAfter("Thu, 17 Dec 2026 10:00:07 GMT", now), 7_000)
  assert.equal(parseRetryAfter("Thu, 17 Dec 2026 09:59:00 GMT", now), 0)
  assert.equal(parseRetryAfter("not a date", now), 0)
  assert.equal(parseRetryAfter("", now), 0)
  assert.equal(parseRetryAfter("99999999", now), 30 * 60 * 1000)
  assert.equal(retryAfterMsOf(new Headers({ "retry-after": "3" }), now), 3_000)
  assert.equal(retryAfterMsOf({ "Retry-After": "4" }, now), 4_000)
  assert.equal(retryAfterMsOf(new Headers({ "x-ratelimit-reset-after": "2" }), now), 2_000)
})

test("classifyUpstream：429 限流 / 403 三类 / 402 / 404 / 5xx / 超时 / 中止", () => {
  assert.equal(classifyUpstream({ status: 429, text: "too many requests", headers: { "retry-after": "9" } }).kind, "rate_limit")
  assert.equal(classifyUpstream({ status: 429, text: "too many requests", headers: { "retry-after": "9" } }).retryAfterMs, 9_000)
  assert.equal(classifyUpstream({ status: 429, text: "credits exhausted" }).kind, "quota")
  // 免费模型窗口用完的 429 点名重置时间并提示可切换其他模型：不按账号限流冷却
  const winAi = classifyUpstream({
    status: 429,
    text: "WorkBuddy AI: usage exceeds frequency limit, but don't worry, your usage will reset at 2026-12-27 02:07:24 UTC+8, alternatively, you can switch to the other models to continue using it.",
  })
  assert.equal(winAi.kind, "window_limit")
  assert.equal(winAi.cooldown, false)
  const winCn = classifyUpstream({ status: 429, text: "WorkBuddy: 您的使用量已超出频率限制，将在 2026-11-02 19:17:02 UTC+8 重置，您也可以切换其他模型继续使用。" })
  assert.equal(winCn.kind, "window_limit")
  assert.equal(winCn.cooldown, false)

  const risk = classifyUpstream({ status: 403, text: '{"code":11140,"msg":"request illegal"}' })
  assert.equal(risk.kind, "risk_control")
  assert.equal(risk.cooldown, true)
  const content = classifyUpstream({ status: 403, text: "Illegal API invocation from an unapproved channel" })
  assert.equal(content.kind, "content_filtered")
  assert.equal(content.cooldown, false)
  const perm = classifyUpstream({ status: 403, text: "permission denied: no access" })
  assert.equal(perm.kind, "permission_denied")
  assert.equal(classifyUpstream({ status: 403, text: "11158:model not allowed for user type" }).kind, "permission_denied")

  assert.equal(classifyUpstream({ status: 402, text: "payment required" }).kind, "quota")
  assert.equal(classifyUpstream({ status: 404, text: "model not found" }).kind, "model_unavailable")
  assert.equal(classifyUpstream({ status: 503, text: "unavailable" }).kind, "upstream_unavailable")
  assert.equal(classifyUpstream({ error: { name: "TimeoutError", message: "x" } }).kind, "timeout")
  assert.equal(classifyUpstream({ error: { name: "AbortError", message: "x" } }).kind, "aborted")
  assert.equal(classifyUpstream({ status: 401, text: "unauthorized" }).kind, "auth_expired")
})

test("每种分类都有中文 hint，且状态码对应 ERROR-CODES 词表", () => {
  for (const kind of ["quota", "model_unavailable", "rate_limited", "window_limit", "risk_control", "content_filtered", "permission_denied", "upstream_unavailable", "timeout", "aborted"]) {
    assert.ok(HINTS[kind] && /[一-鿿]/.test(HINTS[kind]), `${kind} 需要中文 hint`)
  }
  assert.equal(CODES.rateLimited, "rate_limited")
  assert.equal(CODES.upstreamTimeout, "upstream_timeout")
})

test("annotateErrorText：保留原 JSON 字段并追加 hint、空体/HTML/纯文本都覆盖", () => {
  const json = annotateErrorText(403, '{"error":{"message":"nope","code":"X"}}', classifyUpstream({ status: 403, text: "" }))
  const parsed = JSON.parse(json.body)
  assert.equal(parsed.error.code, "X")
  assert.ok(parsed.error.message.startsWith("nope — "))
  assert.ok(parsed.error.message.includes(HINTS.permission_denied))

  const empty = annotateErrorText(502, "", classifyUpstream({ status: 502, text: "" }))
  assert.ok(JSON.parse(empty.body).error.message.includes(HINTS.upstream_unavailable))

  const html = annotateErrorText(503, "<html><body><h1>502 Bad Gateway</h1></body></html>", classifyUpstream({ status: 503, text: "" }))
  assert.match(html.contentType, /json/)
  assert.ok(JSON.parse(html.body).error.message.includes("502 Bad Gateway"))

  const plain = annotateErrorText(500, "boom", classifyUpstream({ status: 500, text: "" }))
  assert.ok(plain.body.startsWith("boom — "))

  // 已有 hint 不重复追加
  const once = annotateErrorText(403, `nope — ${HINTS.permission_denied}`, classifyUpstream({ status: 403, text: "" }))
  assert.equal(once.body, `nope — ${HINTS.permission_denied}`)
})

test("cooldownResponse / timeoutResponse / abortResponse / streamErrorFrame 形状", async () => {
  const site = { name: "WorkBuddy" }
  const cool = cooldownResponse(site, { kind: "rate_limit", retryAfterMs: 12_300 })
  assert.equal(cool.status, 429)
  assert.equal(cool.headers.get("Retry-After"), "13")
  assert.equal(cool.headers.get(KIND_HEADER), "rate_limit_cooldown")
  const coolBody = await cool.json()
  assert.equal(coolBody.error.code, "rate_limited")
  assert.ok(coolBody.error.message.includes("13"))

  const risk = cooldownResponse(site, { kind: "risk_control", retryAfterMs: 30_000 })
  assert.equal(risk.status, 503)
  assert.equal(risk.headers.get(KIND_HEADER), "risk_control_cooldown")

  const timeout = timeoutResponse(site, 60_000)
  assert.equal(timeout.status, 504)
  assert.equal((await timeout.clone().json()).error.code, "upstream_timeout")
  assert.ok((await timeout.json()).error.message.includes("超时"))

  const aborted = abortResponse(site)
  assert.equal(aborted.status, 499)
  assert.ok((await aborted.json()).error.message.includes("取消"))

  const frame = streamErrorFrame(site, "stream_idle_timeout", 120_000)
  assert.equal(frame.error.type, "upstream_error")
  assert.equal(frame.error.code, "upstream_timeout")
  assert.equal(frame.error.status, 504)
  assert.ok(frame.error.message.includes("空闲超时"))
})

test("annotateErrorResponse 经 classifyResponse：补 header、记冷却、不重复污染", async () => {
  const gate = createRequestGate({ minIntervalMs: 0 })
  const res = new Response(JSON.stringify({ error: { message: "too many" } }), { status: 429, headers: { "retry-after": "2" } })
  const out = await classifyResponse(res, { gate, key: "acc", site: { name: "WorkBuddy" } })
  assert.equal(out.status, 429)
  assert.equal(out.headers.get(KIND_HEADER), "rate_limit")
  assert.ok(out.headers.get("retry-after"))
  assert.ok((await out.json()).error.message.includes(HINTS.rate_limited))
  assert.ok(gate.check("acc").limited)

  // 已有 kind header 的响应只补记冷却，不改正文
  const gate2 = createRequestGate({ minIntervalMs: 0 })
  const marked = new Response('{"error":{"message":"restricted"}}', {
    status: 403,
    headers: { [KIND_HEADER]: "risk_control" },
  })
  const kept = await classifyResponse(marked, { gate: gate2, key: "acc2", site: { name: "WorkBuddy" } })
  assert.equal(await kept.text(), '{"error":{"message":"restricted"}}')
  assert.ok(gate2.check("acc2").limited)
  assert.equal(gate2.check("acc2").kind, "risk_control")
})

function fakeFetchSequence(reply) {
  let count = 0
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes("/v3/config") || target.includes("/console/enterprises/personal/models")) {
      return new Response(JSON.stringify({ code: 0, data: {} }), {
        headers: { "content-type": "application/json" },
      })
    }
    count += 1
    return reply(url, init, count)
  }
  return {
    count: () => count,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

const authFor = (site) => ({
  type: "oauth",
  access: "access-token",
  refresh: "refresh-token",
  uid: "u-errors",
  domain: new URL(site.webBase).host,
  expires: Date.now() + 3600_000,
})

async function chatCall(plugin, site, { signal } = {}) {
  const hooks = await plugin({ client: {} })
  const opts = await hooks.auth.loader(async () => authFor(site))
  return opts.fetch(`${site.endpoint}/v2/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "glm-5.3", reasoning_effort: "low", stream: true, messages: [{ role: "user", content: "hi" }] }),
    ...(signal ? { signal } : {}),
  })
}

test("两区 loader：429 透传 Retry-After + 本地冷却阻断第二次请求", async () => {
  const { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin } = await import("../index.mjs")
  const cases = [
    [WorkBuddyAuthPlugin, SITES.workbuddy],
    [WorkBuddyAIAuthPlugin, SITES["workbuddy-ai"]],
  ]
  for (const [plugin, site] of cases) {
    const fake = fakeFetchSequence(
      () => new Response(JSON.stringify({ error: { message: "too many requests" } }), { status: 429, headers: { "retry-after": "2" } }),
    )
    try {
      const hooks = await plugin({ client: {} })
      const opts = await hooks.auth.loader(async () => authFor(site))
      const call = () =>
        opts.fetch(`${site.endpoint}/v2/chat/completions`, {
          method: "POST",
          body: JSON.stringify({ model: "glm-5.3", reasoning_effort: "low", stream: true, messages: [{ role: "user", content: "hi" }] }),
        })
      const first = await call()
      assert.equal(first.status, 429)
      assert.equal(first.headers.get("retry-after"), "2")
      assert.equal(first.headers.get(KIND_HEADER), "rate_limit")
      assert.ok((await first.json()).error.message.includes(HINTS.rate_limited))

      const second = await call()
      assert.equal(second.status, 429)
      assert.equal(second.headers.get(KIND_HEADER), "rate_limit_cooldown")
      assert.ok(Number(second.headers.get("retry-after")) >= 1)
      assert.ok((await second.json()).error.message.includes("限流冷却"))
      assert.equal(fake.count(), 1, "冷却期内不该再发上游")
    } finally {
      fake.restore()
    }
  }
})

test("两区 loader：模型免费额度用完的 429 不触发账号冷却，其他模型照常发上游", async () => {
  const { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin } = await import("../index.mjs")
  const cases = [
    [WorkBuddyAuthPlugin, SITES.workbuddy, "WorkBuddy: 您的使用量已超出频率限制，将在 2026-11-02 19:17:02 UTC+8 重置，您也可以切换其他模型继续使用。", "hy4.1-flash"],
    [WorkBuddyAIAuthPlugin, SITES["workbuddy-ai"], "WorkBuddy AI: usage exceeds frequency limit, but don't worry, your usage will reset at 2026-12-27 02:07:24 UTC+8, alternatively, you can switch to the other models to continue using it.", "kimi-k3.2-flash"],
  ]
  for (const [plugin, site, text, other] of cases) {
    const fake = fakeFetchSequence((_url, _init, count) => {
      if (count === 1) return new Response(text, { status: 429, headers: { "content-type": "text/plain" } })
      return new Response(
        `data: {"model":"${other}","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      )
    })
    try {
      const hooks = await plugin({ client: {} })
      const opts = await hooks.auth.loader(async () => authFor(site))
      const call = (model) =>
        opts.fetch(`${site.endpoint}/v2/chat/completions`, {
          method: "POST",
          body: JSON.stringify({ model, reasoning_effort: "low", stream: true, messages: [{ role: "user", content: "hi" }] }),
        })
      const first = await call("deepseek-v4.1-flash-1214")
      assert.equal(first.status, 429)
      assert.equal(first.headers.get(KIND_HEADER), "window_limit")
      assert.ok((await first.text()).includes("免费额度已用完"))
      const second = await call(other)
      assert.equal(second.status, 200, "另一模型的请求不该被账号冷却挡住")
      assert.equal(fake.count(), 2)
      await second.text()
    } finally {
      fake.restore()
    }
  }
})

test("两区 loader：403 风控冷却、权限不冷却、内容过滤不冷却", async () => {
  const { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin } = await import("../index.mjs")
  const cases = [
    [WorkBuddyAuthPlugin, SITES.workbuddy],
    [WorkBuddyAIAuthPlugin, SITES["workbuddy-ai"]],
  ]
  for (const [plugin, site] of cases) {
    // risk: explained 识别 11140，classifyResponse 记冷却
    let fake = fakeFetchSequence(() => new Response(JSON.stringify({ code: 11140, msg: "request illegal" }), { status: 403 }))
    try {
      const hooks = await plugin({ client: {} })
      const opts = await hooks.auth.loader(async () => authFor(site))
      const call = () =>
        opts.fetch(`${site.endpoint}/v2/chat/completions`, {
          method: "POST",
          body: JSON.stringify({ model: "glm-5.3", reasoning_effort: "low", stream: true, messages: [{ role: "user", content: "hi" }] }),
        })
      const first = await call()
      assert.equal(first.status, 403)
      assert.equal(first.headers.get(KIND_HEADER), "risk_control")
      assert.ok((await first.json()).error.message.endsWith(_internal.RESTRICTED_HINT))
      const second = await call()
      assert.equal(second.status, 503)
      assert.equal(second.headers.get(KIND_HEADER), "risk_control_cooldown")
      assert.equal(fake.count(), 1)
    } finally {
      fake.restore()
    }

    // permission: 403 加 hint，但不冷却，第二次照常发上游
    fake = fakeFetchSequence(
      () => new Response(JSON.stringify({ error: { message: "permission denied" } }), { status: 403, headers: { "content-type": "application/json" } }),
    )
    try {
      const hooks = await plugin({ client: {} })
      const opts = await hooks.auth.loader(async () => authFor(site))
      const call = () =>
        opts.fetch(`${site.endpoint}/v2/chat/completions`, {
          method: "POST",
          body: JSON.stringify({ model: "glm-5.3", reasoning_effort: "low", stream: true, messages: [{ role: "user", content: "hi" }] }),
        })
      const first = await call()
      assert.equal(first.status, 403)
      assert.equal(first.headers.get(KIND_HEADER), "permission_denied")
      const body = await first.json()
      assert.ok(body.error.message.includes("permission denied"))
      assert.ok(body.error.message.includes(HINTS.permission_denied))
      const second = await call()
      assert.equal(second.status, 403)
      assert.equal(fake.count(), 2)
    } finally {
      fake.restore()
    }
  }
})

test("loader：402 / 404 / 5xx 带中文 hint；400 原样不动", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  const site = SITES.workbuddy
  for (const [status, kind, hintPart] of [
    [402, "quota", "余额或套餐积分不足"],
    [404, "model_unavailable", "找不到这个模型"],
    [503, "upstream_unavailable", "服务暂时不可用"],
  ]) {
    const fake = fakeFetchSequence(
      () => new Response(JSON.stringify({ error: { message: `upstream ${status}` } }), { status, headers: { "content-type": "application/json" } }),
    )
    try {
      const res = await chatCall(WorkBuddyAuthPlugin, site)
      assert.equal(res.status, status)
      assert.equal(res.headers.get(KIND_HEADER), kind)
      const body = await res.json()
      assert.ok(body.error.message.includes(`upstream ${status}`))
      assert.ok(body.error.message.includes(hintPart))
    } finally {
      fake.restore()
    }
  }

  // 400（例如 prompt too long）不挂 hint，保持上游原文
  const body400 = JSON.stringify({ code: 11102, msg: "prompt is too long: 10 tokens > 8 maximum" })
  const fake = fakeFetchSequence(() => new Response(body400, { status: 400, headers: { "content-type": "application/json" } }))
  try {
    const res = await chatCall(WorkBuddyAuthPlugin, site)
    assert.equal(res.status, 400)
    assert.equal(res.headers.get(KIND_HEADER), null)
    assert.equal(await res.text(), body400)
  } finally {
    fake.restore()
  }
})

test("loader：首包超时返回 504 + 中文 hint，客户端中止返回 499", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  const site = SITES.workbuddy
  const old = process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS
  process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS = "25"
  const original = globalThis.fetch
  globalThis.fetch = async (_url, init) =>
    new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true })
    })
  try {
    const res = await chatCall(WorkBuddyAuthPlugin, site)
    assert.equal(res.status, 504)
    assert.equal(res.headers.get(KIND_HEADER), "timeout")
    const body = await res.json()
    assert.equal(body.error.code, "upstream_timeout")
    assert.ok(body.error.message.includes("超时"))
  } finally {
    globalThis.fetch = original
    if (old === undefined) delete process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS
    else process.env.WORKBUDDY_FIRST_PACKET_TIMEOUT_MS = old
  }

  // 客户端已经 abort：不发上游，返回 499 + hint
  const controller = new AbortController()
  controller.abort()
  const fake = fakeFetchSequence(() => {
    throw new Error("must not fetch when aborted")
  })
  try {
    const res = await chatCall(WorkBuddyAuthPlugin, site, { signal: controller.signal })
    assert.equal(res.status, 499)
    assert.equal(res.headers.get(KIND_HEADER), "aborted")
    const body = await res.json()
    assert.ok(body.error.message.includes("取消"))
    assert.equal(fake.count(), 0)
  } finally {
    fake.restore()
  }
})

test("错误消息经 redactText：刷新失败不泄露 Bearer / key", async () => {
  const fake = fakeFetchSequence(
    () => new Response(JSON.stringify({ code: 11001, msg: "bad token Bearer abcdef123456" }), { status: 401 }),
  )
  try {
    let message = ""
    try {
      await fresh(SITES.workbuddy, null, { access: "", refresh: "r1", expires: 1 })
    } catch (e) {
      message = e.message
    }
    assert.ok(message.includes("bad token"))
    assert.ok(message.includes("[REDACTED]"))
    assert.equal(message.includes("abcdef123456"), false)
  } finally {
    fake.restore()
  }
})
