// tests/security-defaults.test.mjs —— 风险自动任务默认值、验证码不代解、并发与节流
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import * as entry from "../index.mjs"
import { _internal } from "../src/workbuddy/runtime.mjs"
import { SITES } from "../src/sites.mjs"

const { startGrowth, GROWTH_CENTER, AUTO_COMPENSATION, FREE_ONLY, EXTENDED_CATALOG } = _internal

test("成长中心默认关闭（未设置不跑）；显式 true 才可能启动；国际版永远不跑", async () => {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return new Response("unexpected", { status: 500 })
  }
  try {
    const auth = { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 3600_000, uid: "u-sec", domain: "www.workbuddy.cn" }
    // 选项未设置（magpie 不传 / 返回 undefined）→ 不启动后台轮
    assert.equal(startGrowth(SITES.workbuddy, auth, { option: () => undefined }), undefined)
    assert.equal(startGrowth(SITES.workbuddy, auth, {}), undefined)
    assert.equal(startGrowth(SITES.workbuddy, auth, { option: () => false }), undefined)
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(calls.length, 0, "默认关闭时不应发出任何成长中心请求")

    // 国际版即使打开选项也不跑（没有成长中心端点）
    assert.equal(startGrowth(SITES["workbuddy-ai"], auth, { option: () => true }), undefined)
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(calls.length, 0)
  } finally {
    globalThis.fetch = original
  }
})

test("两区 options：成长中心声明默认关闭，补偿/免费/增强目录选项齐全且可关", async () => {
  const cn = await entry.WorkBuddyAuthPlugin({ client: {} })
  const ai = await entry.WorkBuddyAIAuthPlugin({ client: {} })
  const growth = cn.auth.options.find((o) => o.key === GROWTH_CENTER)
  assert.ok(growth)
  assert.equal(growth.default, false)
  assert.match(growth.description, /Off by default/i)
  assert.match(growth.descriptions.zh, /默认关闭/)
  // 国际服没有成长中心与补偿选项
  assert.equal(ai.auth.options.find((o) => o.key === GROWTH_CENTER), undefined)
  assert.equal(cn.auth.options.find((o) => o.key === AUTO_COMPENSATION).default ?? false, false)
  for (const o of [FREE_ONLY, EXTENDED_CATALOG]) {
    assert.ok(cn.auth.options.find((x) => x.key === o))
    assert.ok(ai.auth.options.find((x) => x.key === o))
  }
})

test("签到成功但未打开自动补偿选项时不领取补偿；成长中心也不启动", async () => {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = new URL(String(url))
    calls.push(u.pathname)
    if (u.pathname === "/v2/billing/meter/checkin-activity-status") {
      return Response.json({ code: 0, msg: "ok", data: { active: true, today_checked_in: false } })
    }
    if (u.pathname === "/v2/billing/meter/daily-checkin") {
      return Response.json({ code: 0, msg: "ok", data: { credit: 30, streak_days: 1 } })
    }
    return new Response("unexpected", { status: 404 })
  }
  try {
    const plugin = await entry.WorkBuddyAuthPlugin({
      client: {},
      magpie: { option: (_id, key) => (key === AUTO_COMPENSATION ? false : key === GROWTH_CENTER ? false : false) },
    })
    const auth = { type: "oauth", access: "at", refresh: "r", expires: Date.now() + 3600_000, uid: "u-sec2", domain: "" }
    const out = await plugin.auth.checkin(async () => auth)
    assert.equal(out.outcome, "claimed")
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(calls, ["/v2/billing/meter/checkin-activity-status", "/v2/billing/meter/daily-checkin"])
  } finally {
    globalThis.fetch = original
  }
})

test("验证码模块未接入登录/签到路径：不代解验证码", () => {
  const files = [
    "../index.mjs",
    "../src/workbuddy/runtime.mjs",
    "../src/workbuddy/growth.mjs",
    "../src/browser-login.mjs",
    "../src/desktop-import.mjs",
    "../src/api.mjs",
  ]
  for (const rel of files) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8")
    assert.doesNotMatch(src, /rotation-captcha|vision-clock|solveRotationCaptcha|decideDegFromImage/, `${rel} 不应代解验证码`)
    assert.doesNotMatch(src, /invite\.mjs|makeInviteMethod|createInviteStore/, `${rel} 不应接入邀请自动任务`)
  }
})

test("两区登录方式与选项里没有邀请码 / 验证码自动流程", async () => {
  for (const factory of [entry.WorkBuddyAuthPlugin, entry.WorkBuddyAIAuthPlugin]) {
    const hooks = await factory({ client: {} })
    assert.equal(hooks.auth.maxConcurrency, 4)
    assert.deepEqual(hooks.auth.options.map((o) => o.key).filter((k) => /invite|captcha/i.test(k)), [])
    for (const method of hooks.auth.methods) {
      assert.doesNotMatch(String(method.label ?? ""), /invite|邀请|captcha|验证码/i)
      assert.equal(method.prompts, undefined)
    }
  }
})

test("loader 按账号节流：连续两次请求的起点至少相隔默认最小间隔", async () => {
  const times = []
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    const target = String(url)
    if (target.includes("/v3/config") || target.includes("/console/enterprises/personal/models")) {
      return new Response(JSON.stringify({ code: 0, data: {} }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (target.includes("/v2/chat/completions")) times.push(Date.now())
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  }
  try {
    const hooks = await entry.WorkBuddyAuthPlugin({ client: {} })
    const opts = await hooks.auth.loader(async () => ({
      type: "oauth",
      access: "at",
      refresh: "rt",
      uid: "u-pacing",
      domain: "www.workbuddy.cn",
      expires: Date.now() + 3600_000,
    }))
    const call = () =>
      opts.fetch("https://copilot.tencent.com/v2/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "glm-5.3", reasoning_effort: "low", stream: true, messages: [{ role: "user", content: "hi" }] }),
      })
    const first = await call()
    assert.equal(first.status, 200)
    const second = await call()
    assert.equal(second.status, 200)
    assert.equal(times.length, 2)
    assert.ok(times[1] - times[0] >= 70, `节流间隔太小：${times[1] - times[0]}ms`)
  } finally {
    globalThis.fetch = original
  }
})
