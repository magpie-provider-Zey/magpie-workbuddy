// tests/id-audit-20261224.test.mjs —— 2026-12-24 排查后的回归：
//   · hy4 家族（两区，实时目录 onlyReasoning:true）实测 reasoning_effort "none" 关思考，列出 none 档；
//   · workbuddy-ai 的 GLM 模型实测能看图，noImages 已移除；
//   · 非 2xx 响应带 x-magpie-error-model（实际发往上游的模型 id），JSON 错误体补 model / error.model；
//     上游 400 正文逐字保留，只加头；流内超时错误帧带 error.model。
import test from "node:test"
import assert from "node:assert/strict"

import {
  ERROR_MODEL_HEADER,
  KIND_HEADER,
  cooldownResponse,
  streamErrorFrame,
  withErrorModel,
} from "../src/errors.mjs"
import { _internal } from "../src/workbuddy/runtime.mjs"
import { SITES, upstreamModelIdOf } from "../src/sites.mjs"
import { normalizeSuccessResponse } from "../src/echo-model.mjs"
import { unz } from "./community/testdata/unz.mjs"

const { liveModels } = _internal

const later = () => Date.now() + 3600_000
const authFor = (site) => ({
  type: "oauth",
  access: "access-token",
  refresh: "refresh-token",
  uid: "u-id-audit",
  domain: new URL(site.webBase).host,
  expires: later(),
})

// answers /v3/config with data{} and everything else with reply(url, init)
function fakeServe(reply) {
  const original = globalThis.fetch
  const chats = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes("/v3/config") || target.includes("/console/enterprises/personal/models")) {
      return new Response(JSON.stringify({ code: 0, data: {} }), { headers: { "content-type": "application/json" } })
    }
    chats.push({ url: target, body: unz(init?.body) })
    return reply(target, init)
  }
  return {
    chats,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

async function chat(plugin, site, model, extra = {}) {
  const hooks = await plugin({ client: {} })
  const opts = await hooks.auth.loader(async () => authFor(site))
  return opts.fetch(`${site.endpoint}/v2/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, reasoning_effort: "low", stream: true, messages: [{ role: "user", content: "hi" }], ...extra }),
  })
}

test("上游 429/404/403 带 x-magpie-error-model（实际发往上游的 id）与 JSON model / error.model", async () => {
  const { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin } = await import("../index.mjs")
  const cases = [
    [WorkBuddyAuthPlugin, SITES.workbuddy, "deepseek-v4.1-flash-1214", "deepseek-v4.1-flash", 429],
    [WorkBuddyAIAuthPlugin, SITES["workbuddy-ai"], "deepseek-v4.1-flash-1214-sg", "deepseek-v4.1-flash-sg", 429],
    [WorkBuddyAIAuthPlugin, SITES["workbuddy-ai"], "deepseek-v4.1-flash-1214", "deepseek-v4.1-flash", 404],
    [WorkBuddyAuthPlugin, SITES.workbuddy, "glm-5.3", "glm-5.3", 403],
  ]
  for (const [plugin, site, requested, upstream, status] of cases) {
    assert.equal(upstreamModelIdOf(site, requested), upstream)
    const fake = fakeServe(
      () =>
        new Response(JSON.stringify({ error: { message: "upstream nope" } }), {
          status,
          headers: { "content-type": "application/json", ...(status === 429 ? { "retry-after": "1" } : {}) },
        }),
    )
    try {
      const res = await chat(plugin, site, requested)
      assert.equal(res.status, status, `${requested} status`)
      assert.equal(res.headers.get(ERROR_MODEL_HEADER), upstream, `${requested} header`)
      assert.equal(fake.chats.length, 1)
      const sent = JSON.parse(fake.chats[0].body)
      assert.equal(sent.model, upstream, "发往上游的 id 与头一致")
      const body = await res.json()
      assert.equal(body.model, upstream, "顶层 model")
      assert.equal(body.error.model, upstream, "error.model")
      assert.ok(body.error.message.includes("upstream nope"), "上游原文保留")
    } finally {
      fake.restore()
    }
  }
})

test("上游 400 正文逐字保留，只加 x-magpie-error-model 头（tooLong 判据靠正文）", async () => {
  const { WorkBuddyAIAuthPlugin } = await import("../index.mjs")
  const site = SITES["workbuddy-ai"]
  const body400 = JSON.stringify({ code: 11102, msg: "prompt is too long: 10 tokens > 8 maximum" })
  const fake = fakeServe(() => new Response(body400, { status: 400, headers: { "content-type": "application/json" } }))
  try {
    const res = await chat(WorkBuddyAIAuthPlugin, site, "deepseek-v4.1-flash-1214", { reasoning_effort: undefined })
    assert.equal(res.status, 400)
    assert.equal(res.headers.get(ERROR_MODEL_HEADER), "deepseek-v4.1-flash")
    assert.equal(await res.text(), body400, "400 正文一个字节都不能变")
  } finally {
    fake.restore()
  }
})

test("本地拦截（禁用/仅免费）也带模型归属", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  const site = SITES.workbuddy
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    const target = String(url)
    if (target.includes("/v3/config")) {
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            agents: [{ name: "cli", models: ["glm-5.3"] }],
            models: [{ id: "glm-5.3", name: "GLM-5.3", disabled: true, maxInputTokens: 1000 }],
          },
        }),
        { headers: { "content-type": "application/json" } },
      )
    }
    throw new Error("chat must not be sent for a disabled model")
  }
  try {
    const res = await chat(WorkBuddyAuthPlugin, site, "glm-5.3")
    assert.equal(res.status, 404)
    assert.equal(res.headers.get(ERROR_MODEL_HEADER), "glm-5.3")
    const body = await res.json()
    assert.equal(body.model, "glm-5.3")
    assert.equal(body.error.model, "glm-5.3")
  } finally {
    globalThis.fetch = original
  }
})

test("withErrorModel：非 JSON 正文只加头；已有 model 不覆盖；非错误响应原样", async () => {
  const plain = await withErrorModel(new Response("boom", { status: 502 }), "glm-5.3")
  assert.equal(plain.headers.get(ERROR_MODEL_HEADER), "glm-5.3")
  assert.equal(await plain.text(), "boom")

  const given = await withErrorModel(
    new Response(JSON.stringify({ model: "upstream-own", error: { message: "x", model: "upstream-own" } }), {
      status: 429,
      headers: { "content-type": "application/json" },
    }),
    "deepseek-v4.1-flash",
  )
  const body = await given.json()
  assert.equal(body.model, "upstream-own")
  assert.equal(body.error.model, "upstream-own")
  assert.equal(given.headers.get(ERROR_MODEL_HEADER), "deepseek-v4.1-flash")

  const ok = new Response("fine", { status: 200 })
  assert.equal(await withErrorModel(ok, "glm-5.3"), ok)
  const bare = new Response("x", { status: 429 })
  assert.equal(await withErrorModel(bare, ""), bare)
})

test("流内超时错误帧与本地冷却响应带模型 id", async () => {
  const site = { name: "WorkBuddy" }
  const cool = cooldownResponse(site, { kind: "rate_limit", retryAfterMs: 5_000 }, { model: "deepseek-v4.1-flash" })
  assert.equal(cool.headers.get(ERROR_MODEL_HEADER), "deepseek-v4.1-flash")
  const coolBody = await cool.json()
  assert.equal(coolBody.error.model, "deepseek-v4.1-flash")
  assert.equal(coolBody.model, "deepseek-v4.1-flash")

  const frame = streamErrorFrame(site, "stream_idle_timeout", 120_000, { model: "deepseek-v4.1-flash" })
  assert.equal(frame.error.model, "deepseek-v4.1-flash")

  const stalled = () => new ReadableStream({ start() {} })
  const res = await normalizeSuccessResponse(
    new Response(stalled(), { headers: { "content-type": "text/event-stream" } }),
    { requestedModel: "deepseek-v4.1-flash-1214", errorModel: "deepseek-v4.1-flash", site: SITES.workbuddy, firstChunkTimeoutMs: 20, idleTimeoutMs: 20 },
  )
  const text = await res.text()
  assert.ok(text.includes('"model":"deepseek-v4.1-flash"'), text.slice(0, 300))
  assert.ok(text.includes("stream_first_chunk_timeout"))
})

// 2026-12-24 实发（两区，每次 0 reasoning chars / 0 reasoning tokens）：
// hy4 家族 "none" 关思考，但实时 config onlyReasoning:true、canDisableThinking:false、
// supportedEfforts ["high"]；kimi-k2.8-preview / kimi-k3-1 / glm-5.3 / glm-5.4 用 none 仍会思考。
test("hy4 家族在实时目录里列出 none 档；none 仍思考的模型不列", async () => {
  const ids = ["hy4.1-flash", "hy4.1-flash-paid", "hy4std", "hy4flash", "hy4flash-free", "kimi-k2.8-preview", "kimi-k3-1", "kimi-k3.2-flash", "glm-5.3", "glm-5.4"]
  const row = (id) => ({
    id,
    name: id,
    maxInputTokens: 1000000,
    supportsImages: true,
    supportsToolCall: true,
    supportsReasoning: true,
    onlyReasoning: true,
    reasoning: {
      canDisableThinking: false,
      defaultEffort: "high",
      supportedEfforts: id.startsWith("hy4") ? ["high"] : ["low", "high", "max"],
    },
  })
  const config = { code: 0, data: { agents: [{ name: "cli", models: ids }], models: ids.map(row) } }
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify(config), { headers: { "content-type": "application/json" } })
  try {
    for (const site of [SITES.workbuddy, SITES["workbuddy-ai"]]) {
      const out = Object.fromEntries((await liveModels(site, { access: "a", uid: "u" })).map((m) => [m.id, m]))
      for (const id of ids.filter((x) => x.startsWith("hy4"))) {
        assert.deepEqual(out[id].efforts, ["none", "high"], `${site.id}/${id}`)
        assert.equal(out[id].effort, "high", `${site.id}/${id} default stays high`)
      }
      assert.deepEqual(out["kimi-k2.8-preview"].efforts, ["low", "high", "max"])
      assert.deepEqual(out["kimi-k3-1"].efforts, ["low", "high", "max"])
      assert.deepEqual(out["kimi-k3.2-flash"].efforts, ["low", "high", "max"])
      assert.deepEqual(out["glm-5.3"].efforts, ["low", "high", "max"])
      assert.deepEqual(out["glm-5.4"].efforts, ["low", "high", "max"])
    }
  } finally {
    globalThis.fetch = original
  }
})

test("workbuddy-ai 不再有 noImages 黑名单，GLM 能力位按实时 supportsImages", () => {
  assert.equal(SITES["workbuddy-ai"].noImages, undefined)
  assert.equal(SITES.workbuddy.noImages, undefined)
  const cfg = _internal.configModels(SITES["workbuddy-ai"])
  assert.equal(cfg["glm-5.3"].capabilities.input.image, true)
  assert.equal(cfg["glm-5.3"].attachment, true)
  assert.equal(cfg["glm-5.2"].capabilities.input.image, true)
})
