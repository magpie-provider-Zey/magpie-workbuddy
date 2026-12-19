// tests/model-catalog-rules.test.mjs —— 上下文归一 / K tag / 显示名 / 账号可用性过滤与空回退
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { MODEL_TAG_MAX, ONE_MILLION, SITES, clipModelTag, displayNameOf, idKeyOf, modelTagOf, normalizeContext } from "../src/sites.mjs"
import { defaultEntry, isModelAvailable, isUsable } from "../src/models.mjs"
import { _internal } from "../src/workbuddy/runtime.mjs"

function withFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  return () => {
    globalThis.fetch = original
  }
}

function jsonConfig(data) {
  return new Response(JSON.stringify({ code: 0, data }), { headers: { "content-type": "application/json" } })
}

test("normalizeContext / modelTagOf：1M 归一与 K tag 合并、16 字上限", () => {
  const { normalizeContext: ctx, modelTagOf: tag } = _internal
  assert.equal(normalizeContext(1048576), 1000000)
  assert.equal(normalizeContext(1000000), 1000000)
  assert.equal(normalizeContext(960000), 960000)
  assert.equal(normalizeContext(0), undefined)
  assert.equal(normalizeContext(-1), undefined)
  assert.equal(normalizeContext(undefined), undefined)
  assert.equal(normalizeContext(Number.NaN), undefined)
  assert.equal(ctx(1_500_000), 1_000_000)
  assert.equal(ONE_MILLION, 1_000_000)
  assert.equal(MODEL_TAG_MAX, 16)

  assert.equal(modelTagOf(960000), "960K")
  assert.equal(modelTagOf(400000), "400K")
  assert.equal(modelTagOf(272000), "272K")
  assert.equal(modelTagOf(116000), "116K")
  assert.equal(modelTagOf(40000), "40K")
  assert.equal(modelTagOf(1000000), "")
  assert.equal(modelTagOf(1048576), "")
  assert.equal(modelTagOf(undefined), "")
  assert.equal(modelTagOf(960000, "限时免费"), "960K · 限时免费")
  assert.equal(modelTagOf(1000000, "限时免费"), "限时免费")
  assert.equal(modelTagOf(960000, "夜间折扣"), "960K · 夜间折扣")
  assert.ok(modelTagOf(960000, "一个非常非常非常非常长的原tag").length <= 16)
  assert.ok(modelTagOf(960000, "abcdefghijklmnop").length <= 16)
  assert.equal(modelTagOf(960000, "abcdefghijklmnop"), "960K·abcdefghij…")
  assert.equal(tag(960000, "限时免费"), "960K · 限时免费")
})

test("clipModelTag / modelTagOf：按 code point 截断，emoji 不切出孤立代理", () => {
  const loneSurrogate = (text) => {
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(i + 1)
        if (!(next >= 0xdc00 && next <= 0xdfff)) return true
        i += 1
      } else if (code >= 0xdc00 && code <= 0xdfff) return true
    }
    return false
  }
  const emoji = "😀"
  // 9 个 emoji = 9 code points（18 UTF-16 code units），不超过 16 字，不截断
  const nine = emoji.repeat(9)
  assert.equal(clipModelTag(nine), nine)
  assert.equal(clipModelTag(nine).length, 18)
  // 16 个 emoji = 16 code points，刚好保留
  const exact = emoji.repeat(16)
  assert.equal(clipModelTag(exact), exact)
  // 超过 16 code points：取前 15 个 code point + 省略号
  const clipped = clipModelTag(emoji.repeat(20))
  assert.equal(clipped, `${emoji.repeat(15)}…`)
  assert.equal([...clipped].length, 16)
  assert.equal(loneSurrogate(clipped), false)
  // 旧 slice(0, 15) 会在第 15 个 code unit 处切开代理对
  const mixed = `${"a".repeat(14)}${emoji}bc`
  const mixedClipped = clipModelTag(mixed)
  assert.equal(mixedClipped, `${"a".repeat(14)}${emoji}…`)
  assert.equal(loneSurrogate(mixedClipped), false)
  assert.equal([...mixedClipped].length, 16)

  // 与上下文 tag 合并时同样按 code point 控制 16 字
  const compact = modelTagOf(960000, emoji.repeat(11))
  assert.equal(compact, `960K·${emoji.repeat(11)}`)
  assert.equal([...compact].length, 16)
  assert.equal(loneSurrogate(compact), false)
  const merged = modelTagOf(960000, emoji.repeat(16))
  assert.equal(merged, `960K·${emoji.repeat(10)}…`)
  assert.equal([...merged].length, 16)
  assert.equal(loneSurrogate(merged), false)
})

test("displayNameOf：显示名必须包含公开 id 的字母数字串", () => {
  assert.equal(displayNameOf("hy4-preview-f", "Hy4 preview"), "Hy4 preview f")
  assert.equal(displayNameOf("kimi-k3-1", "Kimi-K3"), "Kimi-K3 1")
  assert.equal(displayNameOf("default-model", "Default"), "Default model")
  assert.equal(displayNameOf("default-model", "Auto"), "Auto (default-model)")
  assert.equal(displayNameOf("deepseek-v4.1-flash-1214-sg", "DeepSeek V4.1 Flash 1214 (SG)"), "DeepSeek V4.1 Flash 1214 (SG)")
  assert.equal(displayNameOf("glm-5.3", ""), "glm-5.3")
  for (const [id, name] of [
    ["hy4-preview-f", "Hy4 preview"],
    ["kimi-k3-1", "Kimi-K3"],
    ["default-model", "Default"],
    ["fast-model", "Fast"],
    ["balanced-model", "Balanced"],
    ["primary-model", "Primary"],
    ["deep-model", "Deep"],
    ["foo-bar", "Fancy"],
  ]) {
    assert.ok(idKeyOf(displayNameOf(id, name)).includes(idKeyOf(id)), `${id} -> ${displayNameOf(id, name)}`)
  }
})

test("configModels：两区静态表 1M 归一、<1M K tag、不写猜的 output、显示名合法", () => {
  for (const site of [SITES.workbuddy, SITES["workbuddy-ai"]]) {
    const listed = _internal.configModels(site)
    const names = Object.values(listed).map((m) => m.name.toLowerCase())
    assert.equal(new Set(names).size, names.length, `${site.id} 静态显示名不能重复`)
    for (const [id, m] of Object.entries(listed)) {
      assert.ok(idKeyOf(m.name).includes(idKeyOf(id)), `${site.id}/${id}: ${m.name}`)
      assert.ok(m.limit && m.limit.context > 0, `${site.id}/${id} limit.context`)
      assert.equal("output" in m.limit, false, `${site.id}/${id} 不应猜 limit.output`)
      if (m.limit.context >= 1000000) assert.equal(m.limit.context, 1000000)
      else assert.equal(m.tag, `${Math.round(m.limit.context / 1000)}K`)
      if (m.limit.context === 1000000) assert.equal(m.tag, undefined)
      assert.ok(!m.tag || m.tag.length <= 16)
    }
  }
  const cn = _internal.configModels(SITES.workbuddy)
  assert.equal(cn.hy3.limit.context, 192000)
  assert.equal(cn.hy3.tag, "192K")
  assert.equal(cn["deepseek-v4.1-flash-1214"].limit.context, 1000000)
  assert.equal(cn["deepseek-v4.1-flash-1214"].tag, undefined)
  assert.equal(cn["deepseek-v4.1-flash-1214"].apiId, "deepseek-v4.1-flash")
  assert.equal(cn["deepseek-v4.1-flash"], undefined)
  const ai = _internal.configModels(SITES["workbuddy-ai"])
  assert.equal(ai["default-model"].limit.context, 176000)
  assert.equal(ai["default-model"].tag, "176K")
  assert.equal(ai["gemini-3.1-pro"].tag, "400K")

  // 缺少上下文时不写 limit、不写 tag
  const synthetic = _internal.configModels({ ...SITES.workbuddy, models: [["no-context", "No-Context"]] })
  assert.equal(synthetic["no-context"].limit, undefined)
  assert.equal(synthetic["no-context"].tag, undefined)
})

test("liveModels：1048576 归一为 1,000,000；<1M 保留真实值并合并上游 tag；缺失输出不写", async () => {
  const restore = withFetch(async () =>
    jsonConfig({
      agents: [{ name: "cli", models: ["big", "small", "tagged", "big-tagged", "no-out"] }],
      models: [
        { id: "big", name: "Big", maxInputTokens: 1048576, maxOutputTokens: 128000, credits: "x0.00" },
        { id: "small", name: "Small", maxInputTokens: 960000, maxOutputTokens: 32000, credits: "x0.10" },
        { id: "tagged", name: "Tagged", maxInputTokens: 272000, tag: "限时免费", credits: "x0.20" },
        { id: "big-tagged", name: "Big Tagged", maxInputTokens: 1048576, tag: "限时免费", credits: "x0.30" },
        { id: "no-out", name: "No Out", maxInputTokens: 400000, maxOutputTokens: 0, credits: "x0.40" },
      ],
    }),
  )
  try {
    const list = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" })
    const byId = Object.fromEntries(list.map((m) => [m.id, m]))
    assert.equal(byId.big.context, 1000000)
    assert.equal(byId.big.tag, undefined)
    assert.equal(byId.big.output, 128000)
    assert.equal(byId.small.context, 960000)
    assert.equal(byId.small.tag, "960K")
    assert.equal(byId.tagged.context, 272000)
    assert.equal(byId.tagged.tag, "272K · 限时免费")
    assert.equal(byId["big-tagged"].context, 1000000)
    assert.equal(byId["big-tagged"].tag, "限时免费")
    assert.equal(byId["no-out"].context, 400000)
    assert.equal(byId["no-out"].tag, "400K")
    assert.equal(byId["no-out"].output, undefined)

    const provider = { id: "workbuddy", models: {} }
    const built = _internal.modelOf(SITES.workbuddy, provider, byId.big)
    assert.deepEqual(built.limit, { context: 1000000, output: 128000 })
    assert.equal(built.tag, undefined)
    const small = _internal.modelOf(SITES.workbuddy, provider, byId.small)
    assert.deepEqual(small.limit, { context: 960000, output: 32000 })
    assert.equal(small.tag, "960K")
    const noOut = _internal.modelOf(SITES.workbuddy, provider, byId["no-out"])
    assert.deepEqual(noOut.limit, { context: 400000 })
    assert.equal("output" in noOut.limit, false)
    const empty = _internal.modelOf(SITES.workbuddy, provider, { id: "bare", name: "Bare" })
    assert.equal(empty.limit, undefined)
    assert.equal(empty.tag, undefined)
  } finally {
    restore()
  }
})

test("实时目录显示名：上游名字缺 id 字母数字时补齐（config-efforts 真实夹具）", async () => {
  const config = readFileSync(new URL("./community/testdata/config-efforts.json", import.meta.url), "utf8")
  const restore = withFetch(async () => new Response(config))
  try {
    const list = await _internal.liveModels(SITES["workbuddy-ai"], { access: "a", uid: "u" })
    const byId = Object.fromEntries(list.map((m) => [m.id, m]))
    assert.equal(byId["default-model"].name, "Auto (default-model)")
    assert.equal(byId["fast-model"].name, "Fast model")
    assert.equal(byId["primary-model"].name, "Primary model")
    for (const m of list) assert.ok(idKeyOf(m.name).includes(idKeyOf(m.id)), `${m.id} / ${m.name}`)
    assert.equal(byId["fast-model"].context, 200000)
    assert.equal(byId["fast-model"].tag, "200K")
    assert.equal(byId["hy3"].context, 192000)
    assert.equal(byId["hy3"].tag, "192K · craft")
    assert.equal(byId["glm-5.2"].context, 1000000)
    assert.equal(byId["glm-5.2"].tag, "craft")
    assert.equal(byId["deepseek-v4.1-flash-1214-sg"].tag, undefined)
    const provider = { id: "workbuddy-ai", models: {} }
    assert.equal(_internal.modelOf(SITES["workbuddy-ai"], provider, byId["hy3"]).tag, "192K · craft")
    assert.equal(_internal.modelOf(SITES["workbuddy-ai"], provider, byId["glm-5.2"]).tag, "craft")
  } finally {
    restore()
  }

  const restore2 = withFetch(async () =>
    jsonConfig({
      agents: [{ name: "cli", models: ["foo-bar"] }],
      models: [{ id: "foo-bar", name: "Fancy", maxInputTokens: 1000 }],
    }),
  )
  try {
    const list = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" })
    assert.equal(list[0].name, "Fancy (foo-bar)")
  } finally {
    restore2()
  }
})

test("upstreamTagOf 读取 tags 数组：合并非上下文 tag，跳过上下文/不可用标记，<=16 且代理对安全", async () => {
  const loneSurrogateRe = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  const restore = withFetch(async () =>
    jsonConfig({
      agents: [{ name: "cli", models: ["crafted-ctx", "crafted-1m", "obj-tags", "emoji-tag", "ctx-only"] }],
      models: [
        { id: "crafted-ctx", name: "Crafted Ctx", maxInputTokens: 272000, tags: ["craft"] },
        { id: "crafted-1m", name: "Crafted 1M", maxInputTokens: 1000000, tags: ["craft"] },
        { id: "obj-tags", name: "Obj Tags", maxInputTokens: 1000000, tags: [{ value: "限时免费" }, { name: "craft" }] },
        { id: "emoji-tag", name: "Emoji Tag", maxInputTokens: 960000, tags: ["😀".repeat(20)] },
        { id: "ctx-only", name: "Ctx Only", maxInputTokens: 400000, tags: ["400K"] },
      ],
    }),
  )
  try {
    const list = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" })
    const byId = Object.fromEntries(list.map((m) => [m.id, m]))
    assert.equal(byId["crafted-ctx"].tag, "272K · craft")
    assert.equal(byId["crafted-1m"].tag, "craft")
    assert.equal(byId["obj-tags"].tag, "限时免费 · craft")
    assert.ok([...byId["emoji-tag"].tag].length <= 16, `tag 长度超限: ${byId["emoji-tag"].tag}`)
    assert.equal(loneSurrogateRe.test(byId["emoji-tag"].tag), false, "tag 不能切出孤立代理")
    assert.equal(byId["emoji-tag"].tag.endsWith("…"), true)
    assert.equal(byId["ctx-only"].tag, "400K", "上下文 tag 不重复合并")
  } finally {
    restore()
  }

  // vip 标记是显式不可用：过滤为空也不得回退重新列出（tag 合并对它无从发生）
  const restore2 = withFetch(async () =>
    jsonConfig({
      agents: [{ name: "cli", models: ["vip-row"] }],
      models: [{ id: "vip-row", name: "Vip Row", maxInputTokens: 400000, tags: ["vip"] }],
    }),
  )
  try {
    await assert.rejects(() => _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" }), /listed no cli models/)
  } finally {
    restore2()
  }
})

test("isModelAvailable / isChatLike：明确不可用字段与 tag 被过滤", () => {
  assert.equal(isModelAvailable({ id: "glm-5.3" }), true)
  assert.equal(isModelAvailable({ id: "glm-5.3", disabled: true }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", enabled: false }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", available: false }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", isAvailable: false }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", visible: false }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", show: false }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", presentation: { visible: false } }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", access: false }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", permission: false }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", status: "unavailable" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", status: "active" }), true)
  for (const tag of ["vip", "lock", "locked", "pay", "paid", "premium", "disabled", "unavailable"]) {
    assert.equal(isModelAvailable({ id: "glm-5.3", tags: [tag] }), false, tag)
    assert.equal(isModelAvailable({ id: "glm-5.3", tags: [{ value: tag }] }), false, `object ${tag}`)
  }
  assert.equal(isModelAvailable({ id: "glm-5.3", tags: ["craft"] }), true)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: "pro" }, { plan: "Pro plan" }), true)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: "pro" }, { plan: "Free plan" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: "pro" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: false }), true)
  assert.equal(isModelAvailable({ id: "glm-5.3", disabled: "true" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", enabled: "false" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", available: "false" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: true }, { plan: "Pro plan" }), false)
  // 空字符串 / null / undefined / false 都要跳过，继续看后续字段
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: "", requiredPlanName: "pro" }, { plan: "Free plan" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: "", requiredPlanName: "pro" }, { plan: "Pro plan" }), true)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: null, requiredPlanCode: "pro" }, { plan: "Free plan" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: undefined, requiredTier: "pro" }, { plan: "Free plan" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: false, minimumPlan: "pro" }, { plan: "Free plan" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: "", requiredPlanCode: false, requiredPlanName: "pro" }, { plan: "Pro plan" }), true)
  assert.equal(isModelAvailable({ id: "glm-5.3", requiredPlan: false, requiredPlanCode: "", requiredPlanName: "" }), true)

  assert.equal(isUsable({ id: "gpt-x", tags: [{ value: "vip" }] }), false)
  assert.equal(isUsable({ id: "gpt-x", available: false }), false)
  assert.equal(isUsable({ id: "gpt-x" }), true)
  assert.equal(_internal.isChatLike({ id: "glm-5.3", maxOutputTokens: 32000 }), true)
  assert.equal(_internal.isChatLike({ id: "glm-5.3", tags: ["vip"] }), false)
  assert.equal(_internal.isChatLike({ id: "glm-5.3", disabled: true }), false)
  assert.equal(_internal.isChatLike({ id: "glm-5.3", presentation: { visible: false } }), false)
  assert.equal(_internal.isChatLike({ id: "glm-5.3", requiredPlan: "pro" }, { plan: "Pro plan" }), true)
})

test("planMatches 只认账户套餐覆盖需求的方向：Pro Max 满足 Pro，Pro 不满足 Pro Max", () => {
  const req = (requiredPlan, plan) => isModelAvailable({ id: "glm-5.3", requiredPlan }, { plan })
  assert.equal(req("pro", "Pro plan"), true)
  assert.equal(req("pro", "Pro Max"), true)
  assert.equal(req("pro", "pro-max"), true)
  assert.equal(req("pro-max", "Pro Max"), true)
  assert.equal(req("pro-max", "Pro plan"), false)
  assert.equal(req("pro-max", "pro"), false)
  assert.equal(req("pro", "Free plan"), false)
  assert.equal(req("pro max", "Pro Max plan"), true)
  assert.equal(req(["pro", "pro-max"], "Pro Max"), true)
  assert.equal(req(["pro-max", "enterprise"], "Pro plan"), false)
})

test("可用状态分别检查 status / availability / accessStatus，不能只读第一个非空", () => {
  assert.equal(isModelAvailable({ id: "glm-5.3", status: "active", availability: "unavailable" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", status: "active", accessStatus: "locked" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", status: "active", availability: "available", accessStatus: "denied" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", status: "disabled", availability: "available", accessStatus: "active" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", status: "active", availability: "AVAILABLE", accessStatus: "Allowed" }), true)
  assert.equal(isModelAvailable({ id: "glm-5.3", Status: "Active", Availability: "UNAVAILABLE" }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", status: "active", availability: false }), false)
  assert.equal(isModelAvailable({ id: "glm-5.3", status: "ACTIVE", availability: "available", accessStatus: "ok" }), true)
})

test("UNAVAILABLE_TAG_RE 边界匹配：不误删 block-context / prepaid / unlocked；补 blocked/suspended/denied", () => {
  for (const tag of ["block-context", "prepaid", "unlocked", "clocks", "unblocked", "unsuspended"]) {
    assert.equal(isModelAvailable({ id: "glm-5.3", tags: [tag] }), true, tag)
    assert.equal(isModelAvailable({ id: "glm-5.3", tags: [{ value: tag }] }), true, `object ${tag}`)
  }
  for (const tag of [
    "vip",
    "VIP-only",
    "lock",
    "locked",
    "requires_vip",
    "pay",
    "paid",
    "premium",
    "disabled",
    "unavailable",
    "forbidden",
    "blocked",
    "Blocked",
    "blocked_by_policy",
    "suspended",
    "SUSPENDED",
    "account-suspended",
    "denied",
    "Denied",
    "access.denied",
  ]) {
    assert.equal(isModelAvailable({ id: "glm-5.3", tags: [tag] }), false, tag)
  }
})

test("liveModels 默认路径按账号可用性过滤；过滤为空只放宽套餐/allowlist，不重新列出禁用项", async () => {
  const data = {
    agents: [{ name: "cli", models: ["ok", "disabled", "vip", "hidden", "gated"] }],
    models: [
      { id: "ok", name: "OK", maxInputTokens: 1000000, credits: "x0.00" },
      { id: "disabled", name: "Disabled", disabled: true, credits: "x0.10" },
      { id: "vip", name: "VIP", tags: ["vip"], credits: "x0.20" },
      { id: "hidden", name: "Hidden", available: false, credits: "x0.30" },
      { id: "gated", name: "Gated", requiredPlan: "pro", credits: "x0.40" },
    ],
  }
  const restore = withFetch(async () => jsonConfig(data))
  try {
    const free = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u", plan: "Free plan" })
    assert.deepEqual(free.map((m) => m.id), ["ok"])
    const pro = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u", plan: "Pro plan" })
    assert.deepEqual(pro.map((m) => m.id), ["ok", "gated"])
  } finally {
    restore()
  }

  // 全部显式不可用（disabled / tags vip）→ 按空目录抛错，绝不回退重新列出
  const allBad = {
    agents: [{ name: "cli", models: ["a", "b"] }],
    models: [
      { id: "a", disabled: true, maxInputTokens: 1000000 },
      { id: "b", tags: ["vip"], maxInputTokens: 400000 },
    ],
  }
  const restore2 = withFetch(async () => jsonConfig(allBad))
  try {
    await assert.rejects(() => _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" }), /listed no cli models/)
  } finally {
    restore2()
  }

  // 回退只放宽账号/套餐门槛：requiredPlan 模型可回退列出，显式禁用/不可用仍不列
  const gated = {
    agents: [{ name: "cli", models: ["disabled", "vip", "gated"] }],
    models: [
      { id: "disabled", disabled: true, maxInputTokens: 1000000 },
      { id: "vip", tags: ["vip"], maxInputTokens: 400000 },
      { id: "gated", requiredPlan: "pro", maxInputTokens: 272000 },
    ],
  }
  const restore2b = withFetch(async () => jsonConfig(gated))
  try {
    const list = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u", plan: "Free plan" })
    assert.deepEqual(list.map((m) => m.id), ["gated"])
  } finally {
    restore2b()
  }

  // 目录页给出可用模型白名单时按它过滤；无匹配时回退原目录
  const listed = { agents: [{ name: "cli", models: ["a", "b"] }], models: [{ id: "a" }, { id: "b" }], availableModels: ["b"] }
  const restore3 = withFetch(async () => jsonConfig(listed))
  try {
    const onlyB = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" })
    assert.deepEqual(onlyB.map((m) => m.id), ["b"])
  } finally {
    restore3()
  }
  const restore4 = withFetch(async () => jsonConfig({ ...listed, availableModels: ["zzz"] }))
  try {
    const fallback = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" })
    assert.deepEqual(fallback.map((m) => m.id), ["a", "b"])
  } finally {
    restore4()
  }
})

test("liveModels 增强目录：scoped 非 chat/不可用行不因回退扩表", async () => {
  const restore = withFetch(async (url) => {
    if (String(url).endsWith("/v3/config")) return jsonConfig({ agents: [{ name: "cli", models: ["a"] }], models: [{ id: "a", tags: ["vip"] }] })
    if (String(url).endsWith(SITES.workbuddy.scopedPath)) {
      return jsonConfig({ data: [{ model: { id: "img-only", name: "Image", tags: ["text-to-image"] } }] })
    }
    return new Response("unexpected", { status: 500 })
  })
  try {
    // config cli 的 a 是显式 vip，不可用；scoped 只有非 chat 行 → 空目录抛错
    await assert.rejects(
      () => _internal.liveModels(SITES.workbuddy, { access: "t", uid: "u1", source: "oauth" }, { scoped: true }),
      /listed no cli models/,
    )
  } finally {
    restore()
  }
})

test("liveModels rawIds 兜底也必须经过 isChatLike 非 chat 过滤，不列出 text-to-image/显式禁用", async () => {
  const base = () => jsonConfig({ agents: [{ name: "cli", models: [] }], models: [] })
  const restore = withFetch(async (url) => {
    if (String(url).endsWith("/v3/config")) return base()
    if (String(url).endsWith(SITES.workbuddy.scopedPath)) {
      return jsonConfig({
        data: [
          { model: { id: "img-only", name: "Image", tags: ["text-to-image"], maxInputTokens: 4000 } },
          { model: { id: "ok", name: "OK", maxInputTokens: 8000 } },
          { model: { id: "gated", name: "Gated", disabled: true, maxInputTokens: 8000 } },
        ],
      })
    }
    return new Response("unexpected", { status: 500 })
  })
  try {
    const list = await _internal.liveModels(SITES.workbuddy, { access: "t", uid: "u-raw", source: "oauth" }, { scoped: true })
    // rawIds 兜底只保留可用 chat 行；disabled 与 text-to-image 都不列出
    assert.deepEqual(list.map((m) => m.id), ["ok"])
    assert.equal(list.some((m) => m.id === "gated"), false)
    assert.equal(list.some((m) => m.id === "img-only"), false)
  } finally {
    restore()
  }

  const restore2 = withFetch(async (url) => {
    if (String(url).endsWith("/v3/config")) return base()
    if (String(url).endsWith(SITES.workbuddy.scopedPath)) {
      return jsonConfig({ data: [{ model: { id: "img-only", name: "Image", tags: ["text-to-image"] } }] })
    }
    return new Response("unexpected", { status: 500 })
  })
  try {
    await assert.rejects(
      () => _internal.liveModels(SITES.workbuddy, { access: "t", uid: "u-raw", source: "oauth" }, { scoped: true }),
      /listed no cli models/,
    )
  } finally {
    restore2()
  }
})

test("过滤为空回退链：全禁用按空目录抛错；回退只放宽账号/套餐门槛", async () => {
  const data = {
    agents: [{ name: "cli", models: ["a", "b"] }],
    models: [
      { id: "a", name: "A", disabled: true, maxInputTokens: 1000000 },
      { id: "b", name: "B", disabled: true, maxInputTokens: 400000 },
    ],
  }
  const restore = withFetch(async () => jsonConfig(data))
  try {
    await assert.rejects(() => _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" }), /listed no cli models/)
  } finally {
    restore()
  }

  // 增强目录：ids 只有 config cli 的 a（显式禁用），rawChatIds 还包含 scoped 的 b
  // （套餐门槛）与 img-only（非 chat）。回退只放宽套餐门槛 → 只列 b，不列 a / img-only。
  const restore2 = withFetch(async (url) => {
    if (String(url).endsWith("/v3/config")) {
      return jsonConfig({ agents: [{ name: "cli", models: ["a"] }], models: [{ id: "a", name: "A", disabled: true }] })
    }
    if (String(url).endsWith(SITES.workbuddy.scopedPath)) {
      return jsonConfig({
        data: [
          { model: { id: "b", name: "B", requiredPlan: "pro", maxInputTokens: 400000 } },
          { model: { id: "img-only", name: "Image", tags: ["text-to-image"] } },
        ],
      })
    }
    return new Response("unexpected", { status: 500 })
  })
  try {
    const list = await _internal.liveModels(SITES.workbuddy, { access: "t", uid: "u-fb", source: "oauth" }, { scoped: true })
    assert.deepEqual(list.map((m) => m.id), ["b"])
    assert.equal(list.some((m) => m.id === "a"), false)
    assert.equal(list.some((m) => m.id === "img-only"), false)
  } finally {
    restore2()
  }
})

test("liveModels config cli 路径也应用非 chat 过滤：text-to-image 不作为聊天模型", async () => {
  const data = {
    agents: [{ name: "cli", models: ["ok", "img-only", "img-string", "tiny", "auto"] }],
    models: [
      { id: "ok", name: "OK", maxInputTokens: 128000 },
      { id: "img-only", name: "Image", tags: ["text-to-image"], maxInputTokens: 4000 },
      { id: "img-string", name: "Image String", tag: "text-to-image", maxInputTokens: 4000 },
      { id: "tiny", name: "Tiny", maxOutputTokens: 256 },
      { id: "auto", name: "Auto", maxInputTokens: 168000 },
    ],
  }
  const restore = withFetch(async () => jsonConfig(data))
  try {
    const list = await _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" })
    assert.deepEqual(list.map((m) => m.id), ["ok", "auto"])
    assert.equal(list.some((m) => m.id === "img-only"), false)
    assert.equal(list.some((m) => m.id === "img-string"), false)
    assert.equal(list.some((m) => m.id === "tiny"), false)
  } finally {
    restore()
  }

  // 增强目录的 config cli 路径同样过滤
  const restore2 = withFetch(async (url) => {
    if (String(url).endsWith("/v3/config")) return jsonConfig(data)
    if (String(url).endsWith(SITES.workbuddy.scopedPath)) return jsonConfig({ data: [] })
    return new Response("unexpected", { status: 500 })
  })
  try {
    const list = await _internal.liveModels(SITES.workbuddy, { access: "t", uid: "u-cli", source: "oauth" }, { scoped: true })
    assert.deepEqual(list.map((m) => m.id), ["ok", "auto"])
    assert.equal(list.some((m) => m.id === "img-only"), false)
    assert.equal(list.some((m) => m.id === "img-string"), false)
  } finally {
    restore2()
  }

  // config cli 只有非 chat 行时按空目录处理
  const restore3 = withFetch(async () =>
    jsonConfig({ agents: [{ name: "cli", models: ["img-only"] }], models: [{ id: "img-only", name: "Image", tags: ["text-to-image"] }] }),
  )
  try {
    await assert.rejects(() => _internal.liveModels(SITES.workbuddy, { access: "a", uid: "u" }), /listed no cli models/)
  } finally {
    restore3()
  }
})

test("defaultEntry：1M 归一、<1M 写 K tag、不猜 output", () => {
  const big = defaultEntry("big", "Big", false, { context: 1048576 })
  assert.deepEqual(big.limit, { context: 1000000 })
  assert.equal(big.tag, undefined)
  const small = defaultEntry("small", "Small", false, { context: 960000, tag: "限时免费" })
  assert.deepEqual(small.limit, { context: 960000 })
  assert.equal(small.tag, "960K · 限时免费")
  const none = defaultEntry("none", "None", false, {})
  assert.equal(none.limit, undefined)
  assert.equal(none.tag, undefined)
})

test("provider.models 静态兜底：明确不可用的条目被剔除，全过滤时不回退原表；套餐门槛可放宽", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  const hooks = await WorkBuddyAuthPlugin({ client: {} })
  const auth = { type: "api", key: "sk-not-remote" }
  const someBad = {
    id: "workbuddy",
    models: {
      keep: { id: "keep", name: "Keep" },
      gone: { id: "gone", name: "Gone", disabled: true },
    },
  }
  const ms = await hooks.provider.models(someBad, { auth })
  assert.deepEqual(Object.keys(ms), ["keep"])
  const allBad = {
    id: "workbuddy",
    models: {
      a: { id: "a", available: false },
      b: { id: "b", tags: ["vip"] },
    },
  }
  const full = await hooks.provider.models(allBad, { auth })
  assert.deepEqual(full, {}, "全部显式不可用时不得回退原表")
  const noneBad = { id: "workbuddy", models: { a: { id: "a", name: "A" } } }
  assert.equal(await hooks.provider.models(noneBad, { auth }), noneBad.models, "无不可用字段时保持原对象")
  const gated = { id: "workbuddy", models: { a: { id: "a", name: "A", requiredPlan: "pro" } } }
  assert.deepEqual(Object.keys(await hooks.provider.models(gated, { auth })), ["a"], "静态回退放宽套餐门槛")
})

test("loader fetch：显式禁用/不可用模型本地拒绝（404），不调用上游 chat", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  const config = () =>
    jsonConfig({
      agents: [{ name: "cli", models: ["ok", "bad", "off", "locked"] }],
      models: [
        { id: "ok", name: "OK", credits: "x0.00", maxInputTokens: 1000 },
        { id: "bad", name: "Bad", disabled: true, credits: "x0.00", maxInputTokens: 1000 },
        { id: "off", name: "Off", status: "unavailable", credits: "x0.00", maxInputTokens: 1000 },
        { id: "locked", name: "Locked", tags: ["vip"], credits: "x0.00", maxInputTokens: 1000 },
      ],
    })
  let chatCalls = 0
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/v3/config")) return config()
    chatCalls += 1
    return new Response(JSON.stringify({ model: "raw", choices: [{ message: { role: "assistant", content: "ok" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }
  try {
    const hooks = await WorkBuddyAuthPlugin({ client: {} })
    const opts = await hooks.auth.loader(async () => ({ type: "api", key: "ck_test0000000000abcdefgh" }))
    const url = "https://copilot.tencent.com/v2/chat/completions"
    for (const [model, extra] of [
      ["bad", {}],
      ["bad", { reasoning_effort: "low" }],
      ["off", { reasoning_effort: "low" }],
      ["locked", {}],
    ]) {
      const res = await opts.fetch(url, {
        method: "POST",
        body: JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "hi" }], ...extra }),
      })
      assert.ok(res.status === 400 || res.status === 404, `${model} status ${res.status}`)
      assert.equal((await res.json()).error.code, "model_not_found")
    }
    assert.equal(chatCalls, 0, "显式禁用/不可用模型一律不调用上游 chat")
    const ok = await opts.fetch(url, {
      method: "POST",
      body: JSON.stringify({ model: "ok", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    assert.equal(ok.status, 200)
    assert.equal(chatCalls, 1)
  } finally {
    globalThis.fetch = original
  }
})

test("loader fetch：冷缓存下静态已知模型 + 客户端 effort 仍先读目录并本地拒绝禁用", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  let chatCalls = 0
  const restore = withFetch(async (url) => {
    if (String(url).endsWith("/v3/config")) {
      return jsonConfig({
        agents: [{ name: "cli", models: ["glm-5.3"] }],
        models: [{ id: "glm-5.3", name: "GLM-5.3", disabled: true, maxInputTokens: 1000 }],
      })
    }
    chatCalls += 1
    return new Response(JSON.stringify({ model: "raw", choices: [{ message: { role: "assistant", content: "ok" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  })
  try {
    const hooks = await WorkBuddyAuthPlugin({ client: {} })
    const opts = await hooks.auth.loader(async () => ({ type: "api", key: "ck_test0000000000abcdefgh" }))
    const res = await opts.fetch("https://copilot.tencent.com/v2/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "glm-5.3",
        stream: true,
        reasoning_effort: "low",
        messages: [{ role: "user", content: "hi" }],
      }),
    })
    assert.ok(res.status === 400 || res.status === 404, `status ${res.status}`)
    assert.equal((await res.json()).error.code, "model_not_found")
    assert.equal(chatCalls, 0, "冷缓存也不能放行 live 目录里显式禁用的静态模型")
  } finally {
    restore()
  }
})

test("provider.models 静态兜底：live 目录全部禁用时用 blocked 集合过滤静态表", async () => {
  const { WorkBuddyAuthPlugin } = await import("../index.mjs")
  const restore = withFetch(async (url) => {
    if (String(url).endsWith("/v3/config")) {
      return jsonConfig({
        agents: [{ name: "cli", models: ["glm-5.3"] }],
        models: [{ id: "glm-5.3", name: "GLM-5.3", disabled: true, maxInputTokens: 1000 }],
      })
    }
    return new Response("unexpected", { status: 500 })
  })
  try {
    const hooks = await WorkBuddyAuthPlugin({ client: {} })
    const provider = {
      id: SITES.workbuddy.id,
      models: {
        "glm-5.3": { id: "glm-5.3", name: "GLM-5.3" },
        keep: { id: "keep", name: "Keep" },
      },
    }
    const ms = await hooks.provider.models(provider, { auth: { type: "api", key: "ck_test0000000000abcdefgh" } })
    assert.equal(ms["glm-5.3"], undefined, "静态回退不得重新列出 live 显式禁用模型")
    assert.ok(ms.keep, "其它静态模型仍可回退列出")
  } finally {
    restore()
  }
})
