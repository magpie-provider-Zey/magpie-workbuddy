// tests/model-id-alias.test.mjs —— 2026-12-17 公开模型 id 清理
//
// workbuddy-ai 的 deepseek-v4.1-flash-sg 对外公开成 deepseek-v4.1-flash-1214-sg
// （显示名 "DeepSeek V4.1 Flash 1214 (SG)"），上游请求仍发 deepseek-v4.1-flash-sg，
// 旧 id 继续作请求别名但不列在模型表里；国服与两区的 deepseek-v4.1-flash 保持原样。
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { SITES, publicModelOf, canonicalModelIdOf, upstreamModelIdOf } from "../src/sites.mjs"
import { _internal } from "../src/workbuddy/runtime.mjs"
import { servedEchoModelFor, knownEchoLabelsOf, rewritePayload } from "../src/echo-model.mjs"
import { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin } from "../index.mjs"
import { unz } from "./community/testdata/unz.mjs"

const KEY = "ck_test0000000000abcdefgh"
const NEW_ID = "deepseek-v4.1-flash-1214-sg"
const OLD_ID = "deepseek-v4.1-flash-sg"
const NEW_NAME = "DeepSeek V4.1 Flash 1214 (SG)"

const CONFIGS = JSON.parse(readFileSync(new URL("./community/testdata/config-561.json", import.meta.url), "utf8"))

const liveConfig = {
  code: 0,
  data: {
    agents: [{ name: "cli", models: ["deepseek-v4.1-flash", OLD_ID] }],
    models: [
      {
        id: "deepseek-v4.1-flash",
        name: "Deepseek-V4.1-Flash",
        maxInputTokens: 1000000,
        maxOutputTokens: 128000,
        credits: "x0.00",
        supportsImages: true,
        supportsToolCall: true,
        supportsReasoning: true,
        onlyReasoning: true,
        reasoning: { defaultEffort: "high", supportedEfforts: ["low", "high", "max"] },
      },
      {
        id: OLD_ID,
        name: "Deepseek-V4.1-Flash SG",
        maxInputTokens: 1000000,
        maxOutputTokens: 128000,
        credits: "x0.03",
        supportsImages: true,
        supportsToolCall: true,
        supportsReasoning: true,
        onlyReasoning: true,
        reasoning: { defaultEffort: "high", supportedEfforts: ["low", "high", "max"] },
      },
    ],
  },
}

function withFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  return () => {
    globalThis.fetch = original
  }
}

test("映射按 provider 区分：只有 workbuddy-ai 映射 -sg，国服 modelIds 为空", () => {
  assert.deepEqual(SITES.workbuddy.modelIds, {})
  const spec = SITES["workbuddy-ai"].modelIds[OLD_ID]
  assert.equal(spec.id, NEW_ID)
  assert.equal(spec.apiId, OLD_ID)
  assert.equal(spec.name, NEW_NAME)
  assert.equal(spec.name.toLowerCase().replace(/[^a-z0-9]/g, ""), spec.id.toLowerCase().replace(/[^a-z0-9]/g, ""))
  assert.equal(publicModelOf(SITES["workbuddy-ai"], NEW_ID), spec)
  assert.equal(publicModelOf(SITES["workbuddy-ai"], OLD_ID), spec)
  assert.equal(publicModelOf(SITES["workbuddy-ai"], `workbuddy-ai/${OLD_ID}`), spec)
  assert.equal(publicModelOf(SITES.workbuddy, OLD_ID), null)
  assert.equal(canonicalModelIdOf(SITES["workbuddy-ai"], OLD_ID), NEW_ID)
  assert.equal(canonicalModelIdOf(SITES["workbuddy-ai"], NEW_ID), NEW_ID)
  assert.equal(canonicalModelIdOf(SITES.workbuddy, OLD_ID), OLD_ID)
  assert.equal(upstreamModelIdOf(SITES["workbuddy-ai"], NEW_ID), OLD_ID)
  assert.equal(upstreamModelIdOf(SITES["workbuddy-ai"], OLD_ID), OLD_ID)
  assert.equal(upstreamModelIdOf(SITES["workbuddy-ai"], "deepseek-v4.1-flash"), "deepseek-v4.1-flash")
  assert.equal(upstreamModelIdOf(SITES.workbuddy, OLD_ID), OLD_ID)
})

test("workbuddy-ai 实时目录：公开 id + 选定显示名 + apiId，能力/上下文/effort/倍率保留，旧 id 不列出", async () => {
  const restore = withFetch(async () => new Response(JSON.stringify(CONFIGS["workbuddy-ai"])))
  try {
    const list = await _internal.liveModels(SITES["workbuddy-ai"], { access: "a", uid: "u" })
    const byId = Object.fromEntries(list.map((m) => [m.id, m]))
    const m = byId[NEW_ID]
    assert.ok(m, "公开 id 应列在实时目录")
    assert.equal(m.name, NEW_NAME)
    assert.equal(m.apiId, OLD_ID)
    assert.equal(m.context, 1000000)
    assert.equal(m.output, 128000)
    assert.equal(m.images, true)
    assert.equal(m.rate, 0.03)
    assert.equal(m.free, false)
    assert.deepEqual(m.efforts, ["none", "low", "high", "max"])
    assert.equal(m.effort, "high")
    assert.equal(byId[OLD_ID], undefined, "旧 id 不应再列在模型表里")
    // 两区 deepseek-v4.1-flash 保持原样
    assert.equal(byId["deepseek-v4.1-flash"].name, "Deepseek-V4.1-Flash")
    assert.equal(byId["deepseek-v4.1-flash"].apiId, undefined)
    assert.equal(byId["deepseek-v4.1-flash"].rate, 0)
    assert.equal(byId["deepseek-v4.1-flash"].free, true)
    // 显示名规则：每个模型的显示名包含 id 的字母数字串，且同供应商无重名
    const alnum = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "")
    for (const model of list) assert.ok(alnum(model.name).includes(alnum(model.id)), `${model.id} / ${model.name}`)
    const names = list.map((model) => model.name.toLowerCase())
    assert.equal(new Set(names).size, names.length)
  } finally {
    restore()
  }
})

test("国服实时目录同名配置不映射：-sg 仍按上游 id 列出，名称与元数据照旧", async () => {
  const restore = withFetch(async () => new Response(JSON.stringify(liveConfig)))
  try {
    const cn = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" })
    const byId = Object.fromEntries(cn.map((m) => [m.id, m]))
    assert.ok(byId[OLD_ID], "国服保持原 id")
    assert.equal(byId[NEW_ID], undefined)
    assert.equal(byId[OLD_ID].apiId, undefined)
    assert.equal(byId[OLD_ID].name, "Deepseek-V4.1-Flash SG")
    assert.equal(byId[OLD_ID].rate, 0.03)
    assert.equal(byId[OLD_ID].free, false)
    assert.equal(byId[OLD_ID].context, 1000000)
    assert.deepEqual(byId[OLD_ID].efforts, ["none", "low", "high", "max"])
  } finally {
    restore()
  }
})

test("provider.models：AI 以公开 id 为键，api.id/apiId 指向上游；国服保持 -sg", async () => {
  const restore = withFetch(async (url) => {
    assert.match(String(url), /\/v3\/config$/)
    return new Response(JSON.stringify(liveConfig))
  })
  try {
    const provider = { id: "workbuddy-ai", models: {} }
    const auth = { type: "api", key: KEY }
    const ai = await WorkBuddyAIAuthPlugin({ client: {} })
    const ms = await ai.provider.models(provider, { auth })
    const m = ms[NEW_ID]
    assert.ok(m, "provider.models 应以公开 id 为键")
    assert.equal(m.id, NEW_ID)
    assert.equal(m.providerID, "workbuddy-ai")
    assert.equal(m.name, NEW_NAME)
    assert.equal(m.api.id, OLD_ID)
    assert.equal(m.apiId, OLD_ID)
    assert.equal(m.api.url, "https://www.workbuddy.ai/v2")
    assert.equal(m.limit.context, 1000000)
    assert.equal(m.limit.output, 128000)
    assert.equal(m.rate, 0.03)
    assert.equal(m.free, false)
    assert.equal(m.capabilities.reasoning, true)
    assert.equal(m.capabilities.toolcall, true)
    assert.equal(m.capabilities.attachment, true)
    assert.equal(m.capabilities.input.image, true)
    assert.deepEqual(Object.keys(m.variants), ["none", "low", "high", "max"])
    assert.equal(ms[OLD_ID], undefined)

    const cn = await WorkBuddyAuthPlugin({ client: {} })
    const cnMs = await cn.provider.models({ id: "workbuddy", models: {} }, { auth })
    assert.ok(cnMs[OLD_ID], "国服保持原 id")
    assert.equal(cnMs[NEW_ID], undefined)
    assert.equal(cnMs[OLD_ID].api.id, OLD_ID)
    assert.equal(cnMs[OLD_ID].apiId, OLD_ID)
    assert.equal(cnMs[OLD_ID].rate, 0.03)
    assert.equal(cnMs[OLD_ID].free, false)
  } finally {
    restore()
  }
})

test("configModels 按 provider 映射（静态表若列出上游 id）", () => {
  const syntheticAi = { ...SITES["workbuddy-ai"], models: [[OLD_ID, "Deepseek-V4.1-Flash", 1000000, ["none", "low", "high", "max"]]] }
  const ai = _internal.configModels(syntheticAi)
  assert.deepEqual(Object.keys(ai), [NEW_ID])
  const m = ai[NEW_ID]
  assert.equal(m.name, NEW_NAME)
  assert.equal(m.apiId, OLD_ID)
  assert.equal(m.limit.context, 1000000)
  assert.equal(m.attachment, true)
  assert.equal(m.capabilities.reasoning, true)
  assert.equal(m.capabilities.input.image, true)
  assert.deepEqual(Object.keys(m.variants), ["none", "low", "high", "max"])

  const syntheticCn = { ...SITES.workbuddy, models: [[OLD_ID, "Deepseek-V4.1-Flash", 1000000, ["none", "low", "high", "max"]]] }
  const cn = _internal.configModels(syntheticCn)
  assert.deepEqual(Object.keys(cn), [OLD_ID])
  assert.equal(cn[OLD_ID].name, "Deepseek-V4.1-Flash sg")
  assert.equal(cn[OLD_ID].apiId, undefined)
})

test("loader 出站：AI 公开 id 与旧 id 都发上游 deepseek-v4.1-flash-sg；国服原样", async () => {
  const sent = []
  const restore = withFetch(async (url, init) => {
    if (String(url).endsWith("/v3/config")) return new Response(JSON.stringify(liveConfig))
    const body = JSON.parse(unz(init.body))
    sent.push(body)
    return new Response(JSON.stringify({ model: OLD_ID, choices: [{ message: { role: "assistant", content: "hi" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  })
  try {
    const ai = await WorkBuddyAIAuthPlugin({ client: {} })
    const aiOpts = await ai.auth.loader(async () => ({ type: "api", key: KEY }))
    const ask = async (opts, url, model) => {
      sent.length = 0
      const res = await opts.fetch(url, {
        method: "POST",
        body: JSON.stringify({ model, stream: false, messages: [{ role: "user", content: "hi" }] }),
      })
      return { status: res.status, body: sent[0], json: await res.json() }
    }
    const aiUrl = "https://www.workbuddy.ai/v2/chat/completions"

    const byPublic = await ask(aiOpts, aiUrl, NEW_ID)
    assert.equal(byPublic.status, 200)
    assert.equal(byPublic.body.model, OLD_ID, "上游收到真实 id")
    assert.equal(byPublic.body.reasoning_effort, "high", "公开 id 走默认 effort")
    assert.equal(byPublic.json.model, NEW_ID, "上游回声收敛回请求的公开 id")

    const byAlias = await ask(aiOpts, aiUrl, OLD_ID)
    assert.equal(byAlias.status, 200)
    assert.equal(byAlias.body.model, OLD_ID, "旧 id 别名仍可用")
    assert.equal(byAlias.body.reasoning_effort, "high", "旧 id 别名也走默认 effort")
    assert.equal(byAlias.json.model, NEW_ID, "magpie 传 api.id（旧 id）给 loader 时回声也写回公开 id")

    // 另一真实模型：上游若回 -sg，响应 model 统一写回请求的公开 id，不泄漏 raw id
    const other = await ask(aiOpts, aiUrl, "deepseek-v4.1-flash")
    assert.equal(other.body.model, "deepseek-v4.1-flash")
    assert.equal(other.json.model, "deepseek-v4.1-flash", "回声统一写回请求的公开 id，不泄漏上游 raw id")

    const cn = await WorkBuddyAuthPlugin({ client: {} })
    const cnOpts = await cn.auth.loader(async () => ({ type: "api", key: KEY }))
    const cnUrl = "https://copilot.tencent.com/v2/chat/completions"
    const cnRes = await ask(cnOpts, cnUrl, OLD_ID)
    assert.equal(cnRes.body.model, OLD_ID, "国服没有映射，原样出站")
    assert.equal(cnRes.json.model, OLD_ID)
  } finally {
    restore()
  }
})

test("free_only：公开 id 与旧别名按同一模型的付费状态拦下，免费模型放行", async () => {
  const sent = []
  const restore = withFetch(async (url, init) => {
    if (String(url).endsWith("/v3/config")) return new Response(JSON.stringify(liveConfig))
    sent.push(JSON.parse(unz(init.body)))
    return new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } })
  })
  try {
    const hooks = await WorkBuddyAIAuthPlugin({
      client: {},
      magpie: { option: (provider, key) => provider === "workbuddy-ai" && key === _internal.FREE_ONLY },
    })
    const opts = await hooks.auth.loader(async () => ({ type: "api", key: KEY }))
    const url = "https://www.workbuddy.ai/v2/chat/completions"
    for (const model of [NEW_ID, OLD_ID]) {
      const res = await opts.fetch(url, {
        method: "POST",
        body: JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "hi" }] }),
      })
      assert.equal(res.status, 404)
      const err = (await res.json()).error
      assert.equal(err.code, "model_not_found")
      assert.match(err.message, /Free models only/)
    }
    assert.equal(sent.length, 0, "付费模型（公开 id 或旧别名）都不发上游")
    const res = await opts.fetch(url, {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    assert.equal(res.status, 200)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].model, "deepseek-v4.1-flash")
  } finally {
    restore()
  }
})

test("回声规则与显示名标签：统一写回请求的公开 id；显示名映射保留", () => {
  const ai = SITES["workbuddy-ai"]
  const cn = SITES.workbuddy
  assert.equal(servedEchoModelFor(OLD_ID, NEW_ID, { site: ai }), NEW_ID)
  assert.equal(servedEchoModelFor(`workbuddy-ai/${OLD_ID}`, NEW_ID, { site: ai }), NEW_ID)
  assert.equal(servedEchoModelFor(NEW_NAME, NEW_ID, { site: ai }), NEW_ID)
  assert.equal(servedEchoModelFor("Deepseek-V4.1-Flash (sg)", NEW_ID, { site: ai }), NEW_ID)
  assert.equal(servedEchoModelFor("deepseek-v4.1-flash", NEW_ID, { site: ai }), NEW_ID)
  assert.equal(servedEchoModelFor(OLD_ID, NEW_ID, { site: cn }), NEW_ID)
  // 请求是旧 id 时同样归一到公开 id；响应已经是公开 id 则不用改
  assert.equal(servedEchoModelFor(NEW_ID, OLD_ID, { site: ai }), null)
  assert.equal(servedEchoModelFor(NEW_ID, NEW_ID, { site: ai }), null)
  assert.equal(servedEchoModelFor(OLD_ID, "deepseek-v4.1-flash", { site: ai }), "deepseek-v4.1-flash")
  // 未映射且带 provider 前缀的 id：canonical/upstream 都剥掉前缀
  assert.equal(canonicalModelIdOf(cn, "workbuddy/glm-5.3"), "glm-5.3")
  assert.equal(canonicalModelIdOf(ai, "workbuddy-ai/deepseek-v4.1-flash"), "deepseek-v4.1-flash")
  assert.equal(upstreamModelIdOf(ai, "workbuddy-ai/deepseek-v4.1-flash"), "deepseek-v4.1-flash")
  assert.equal(upstreamModelIdOf(cn, "workbuddy/glm-5.3"), "glm-5.3")
  assert.equal(servedEchoModelFor("deepseek-v4.1-flash", "workbuddy-ai/deepseek-v4.1-flash", { site: ai }), null)

  const aiLabels = knownEchoLabelsOf(ai)
  assert.equal(aiLabels["deepseek-v4.1-flash (sg)"], NEW_ID)
  assert.equal(aiLabels["deepseek v4.1 flash 1214 (sg)"], NEW_ID)
  const cnLabels = knownEchoLabelsOf(cn)
  assert.equal(cnLabels["deepseek-v4.1-flash (sg)"], OLD_ID)

  const payload = { model: OLD_ID, choices: [{ message: { content: "ok" } }] }
  assert.equal(rewritePayload(payload, NEW_ID, { site: ai }), true)
  assert.equal(payload.model, NEW_ID)
  const untouched = { model: "deepseek-v4.1-flash", choices: [{ message: { content: "ok" } }] }
  assert.equal(rewritePayload(untouched, NEW_ID, { site: ai }), true)
  assert.equal(untouched.model, NEW_ID)
})

test("OFF_TAKEN / 窗口表 / withDefaultEffort 同步新 id", () => {
  assert.equal(_internal.OFF_TAKEN.has(NEW_ID), true)
  assert.equal(_internal.OFF_TAKEN.has(OLD_ID), true)
  assert.equal(_internal.OFF_TAKEN.has("deepseek-v4.1-flash"), true)
  assert.equal(_internal.FREE_WINDOW_AI.provider, "workbuddy-ai")
  assert.equal(_internal.FREE_WINDOW_AI.model, "deepseek-v4.1-flash")
  assert.deepEqual([_internal.FREE_WINDOW_AI.model, ..._internal.FREE_WINDOW_AI.aliases], [
    "deepseek-v4.1-flash",
    NEW_ID,
    OLD_ID,
  ])
  // 国服限量表保持原样（国服 id 未改）
  assert.deepEqual(_internal.CN_ESTIMATED_WINDOWS[0].aliases, [OLD_ID])

  const list = [{ id: NEW_ID, apiId: OLD_ID, effort: "high" }]
  for (const model of [NEW_ID, OLD_ID]) {
    const chat = { model, messages: [] }
    assert.equal(_internal.withDefaultEffort(chat, list), true)
    assert.equal(chat.reasoning_effort, "high")
  }
})
