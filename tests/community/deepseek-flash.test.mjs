// deepseek-v4.1-flash as each build serves it, against each build's own
// /v3/config (testdata/config-561.json: copilot.tencent.com's and
// www.workbuddy.ai's, 2026-10-31, cut to the models compared here).
//   plugins#561: 0.2.7 capped it at 100000 on the China build from one
//   report's error. China Free-plan accounts of three other users took
//   110,041 to 992,389-token prompts there, and the vendor's own refusal of
//   a 1,157,831-token one named 1048576 as the maximum, so both builds give
//   it the config's million again (0.2.8), and a prompt WorkBuddy finds too
//   long is its own 400, passed on as it came.
//   plugins#563: it takes reasoning_effort "none" (0 reasoning tokens),
//   though the config says onlyReasoning, so it lists an off level.
import { afterEach, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { WorkBuddyAuthPlugin, _internal } from "./index.mjs"
import { unz } from "./testdata/unz.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const configs = JSON.parse(readFileSync(new URL("./testdata/config-561.json", import.meta.url), "utf8"))
// 2026-12-19: both builds expose deepseek-v4.1-flash under its 1214 public id.
const PUB = "deepseek-v4.1-flash-1214"

async function listed(site) {
  globalThis.fetch = async () => new Response(JSON.stringify(configs[site]))
  const out = await _internal.liveModels(_internal.SITES[site], { access: "a", uid: "u" })
  return Object.fromEntries(out.map((m) => [m.id, m]))
}

test("the China build's deepseek-v4.1-flash takes the config's million, as its other models do", async () => {
  const m = await listed("workbuddy")
  expect(m[PUB].context).toBe(1000000)
  expect(m["deepseek-v4.1-flash"]).toBeUndefined()
  expect(m["glm-5.3-flash"].context).toBe(1000000)
  expect(m["deepseek-v4-pro"].context).toBe(1000000)
})

test("WorkBuddy AI's deepseek-v4.1-flash keeps the config's million", async () => {
  const m = await listed("workbuddy-ai")
  expect(m[PUB].context).toBe(1000000)
  // 2026-12-19 id alignment: deepseek-v4.1-flash is listed as deepseek-v4.1-flash-1214
  // (apiId keeps the upstream id, the legacy id stays a request alias).
  expect(m[PUB].apiId).toBe("deepseek-v4.1-flash")
  expect(m[PUB].name).toBe("DeepSeek V4.1 Flash 1214")
  expect(m["deepseek-v4.1-flash"]).toBeUndefined()
  // 2026-12-17 id cleanup: workbuddy-ai lists the paid -sg under its public id
  // deepseek-v4.1-flash-1214-sg, keeps the upstream id in apiId, and no longer
  // lists the legacy id (it stays a request alias).
  expect(m["deepseek-v4.1-flash-1214-sg"].context).toBe(1000000)
  expect(m["deepseek-v4.1-flash-1214-sg"].apiId).toBe("deepseek-v4.1-flash-sg")
  expect(m["deepseek-v4.1-flash-1214-sg"].name).toBe("DeepSeek V4.1 Flash 1214 (SG)")
  expect(m["deepseek-v4.1-flash-sg"]).toBeUndefined()
})

test("a context >= 1M is normalized to 1,000,000; a smaller one keeps its real value with a K tag", async () => {
  const cfg = structuredClone(configs.workbuddy)
  for (const d of cfg.data.models) {
    if (d.id === "deepseek-v4.1-flash") d.maxInputTokens = 1048576
    if (d.id === "glm-5.3-flash") d.maxInputTokens = 960000
  }
  globalThis.fetch = async () => new Response(JSON.stringify(cfg))
  const out = await _internal.liveModels(_internal.SITES.workbuddy, { access: "a", uid: "u" })
  const big = out.find((m) => m.id === PUB)
  expect(big.context).toBe(1000000)
  expect(big.tag).toBeUndefined()
  const small = out.find((m) => m.id === "glm-5.3-flash")
  expect(small.context).toBe(960000)
  expect(small.tag).toBe("960K")
})

test("neither build caps a model below its config; static contexts are normalized with K tags", () => {
  for (const site of ["workbuddy", "workbuddy-ai"]) {
    expect(_internal.SITES[site].contextCap).toBeUndefined()
    const listed = _internal.configModels(_internal.SITES[site])
    for (const [id, , context] of _internal.SITES[site].models) {
      const expected = context >= 1000000 ? 1000000 : context
      const key = id === "deepseek-v4.1-flash" ? PUB : id
      expect(listed[key].limit.context).toBe(expected)
      expect("output" in listed[key].limit).toBe(false)
      if (expected >= 1000000) expect(listed[key].tag).toBeUndefined()
      else expect(listed[key].tag).toBe(`${Math.round(expected / 1000)}K`)
    }
  }
  expect(_internal.configModels(_internal.SITES.workbuddy)[PUB].limit.context).toBe(1000000)
})

// The refusal's words are the ones 1529119384 got from copilot.tencent.com
// (plugins#561); the envelope around them is WorkBuddy's {code, msg,
// extError} as it words other 400s, and the bare OpenAI shape.
const TOO_LONG = "prompt is too long: 1157831 tokens > 1048576 maximum"
for (const [shape, body] of [
  ["WorkBuddy's own envelope", { code: 11102, msg: TOO_LONG, extError: { code: "400001", message: TOO_LONG, type: "invalid_request_error", StatusCode: 400 } }],
  ["an OpenAI error", { error: { message: TOO_LONG, type: "invalid_request_error" } }],
]) {
  test(`a prompt WorkBuddy finds too long is its 400 as it came, once, the sign-in kept (${shape})`, async () => {
    const sent = []
    globalThis.fetch = async (_url, init) => {
      sent.push(JSON.parse(unz(init.body)))
      return new Response(JSON.stringify(body), { status: 400, headers: { "content-type": "application/json" } })
    }
    const hooks = await WorkBuddyAuthPlugin({ client: {} })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "access", uid: "uid", expires: Date.now() + 3600_000 }))
    const res = await loader.fetch("https://copilot.tencent.com/v2/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(sent.length).toBe(1)
    expect(res.status).toBe(400)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
    // word for word, so magpie reads it as the context overflowing (its
    // tooLongRe: "prompt is too long"), not as quota or a refusal
    const text = await res.text()
    expect(JSON.parse(text)).toEqual(body)
    expect(text).not.toMatch(/insufficient_quota|permission_error/)
  })
}

test("deepseek-v4.1-flash lists none on both builds, its paid id too", async () => {
  const cn = await listed("workbuddy")
  const ai = await listed("workbuddy-ai")
  expect(cn[PUB].efforts).toEqual(["none", "low", "high", "max"])
  expect(ai[PUB].efforts).toEqual(["none", "low", "high", "max"])
  expect(ai["deepseek-v4.1-flash-1214-sg"].efforts).toEqual(["none", "low", "high", "max"])
  expect(ai["deepseek-v4.1-flash-1214-sg"].apiId).toBe("deepseek-v4.1-flash-sg")
  // its default stays what the config says
  expect(cn[PUB].effort).toBe("high")
  expect(Object.keys(_internal.configModels(_internal.SITES.workbuddy)[PUB].variants)).toEqual(["none", "low", "high", "max"])
})

test("glm-5.3-flash, which can't turn thinking off, still lists no none", async () => {
  const cn = await listed("workbuddy")
  const ai = await listed("workbuddy-ai")
  expect(cn["glm-5.3-flash"].efforts).toEqual(["low", "high", "max"])
  expect(ai["glm-5.3-flash"].efforts).toEqual(["low", "high", "max"])
  expect(cn["deepseek-v4-pro"].efforts).toEqual(["none", "high", "xhigh"])
})
