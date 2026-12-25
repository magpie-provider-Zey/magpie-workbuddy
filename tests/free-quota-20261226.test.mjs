// tests/free-quota-20261226.test.mjs —— 免费模型独立限额进卡片：
//   · 成功响应的 usage.quota 里 shared_models 为空的免费模型，按账号记 percent / reset_at；
//   · 付费模型（shared_models 非空）属于账号共享积分池，不记成免费窗口；
//   · usage() 为每个未过期的免费模型追加只展示窗口，与账本估算的 deepseek 窗口重叠时不重复；
//   · 成功响应改写链（SSE / JSON）在 model 未改动时也把 usage 交给回调。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { _internal } from "../src/workbuddy/runtime.mjs"
import { normalizeSuccessResponse, rewritePayload } from "../src/echo-model.mjs"
import { SITES } from "../src/sites.mjs"

const { recordFreeQuota, readFreeQuota, writeFreeQuota, freeQuotaWindow, freeQuotaWindows, freeQuotaPath, freeWindowName } = _internal

const enc = new TextEncoder()
function streamOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? enc.encode(chunk) : chunk)
      controller.close()
    },
  })
}

const tempHome = () => mkdtempSync(join(tmpdir(), "wb-free-quota-"))
const futureSec = (ms = 3600_000) => Math.floor((Date.now() + ms) / 1000)

test("recordFreeQuota：只记 shared_models 为空的免费模型，过期/付费/缺字段都不记", () => {
  const site = SITES["workbuddy-ai"]
  const a = { type: "oauth", uid: "u-free-quota", accountId: "me@example.com" }
  const home = tempHome()
  const reset = futureSec()
  try {
    recordFreeQuota(site, a, { quota: { model: "kimi-k3.2-flash", percent: 12, reset_at: String(reset), shared_models: [] } }, home)
    let all = readFreeQuota(site, home)
    const keys = Object.keys(all)
    assert.equal(keys.length, 1)
    assert.deepEqual(Object.values(all[keys[0]])[0], { model: "kimi-k3.2-flash", percent: 12, resetAt: reset * 1000 })

    // 付费配对模型（shared_models 非空）是账号共享积分池，不是免费窗口
    recordFreeQuota(site, a, { quota: { model: "kimi-k3.2-flash-paid", percent: 16, reset_at: String(reset), shared_models: ["gpt-5.5"] } }, home)
    all = readFreeQuota(site, home)
    assert.equal(Object.keys(all[keys[0]]).length, 1)

    // 已过期的 reset_at、缺 shared_models、缺 percent 都不记
    recordFreeQuota(site, a, { quota: { model: "hy4.1-flash", percent: 0, reset_at: "1000000000", shared_models: [] } }, home)
    recordFreeQuota(site, a, { quota: { model: "hy4.1-flash", percent: 0, reset_at: String(reset) } }, home)
    recordFreeQuota(site, a, { quota: { model: "hy4.1-flash", reset_at: String(reset), shared_models: [] } }, home)
    assert.equal(Object.keys(readFreeQuota(site, home)[keys[0]]).length, 1)

    // percent 超界被夹到 0–100；reset_at 支持毫秒与数字
    recordFreeQuota(site, a, { quota: { model: "hy4.1-flash", percent: 140, reset_at: reset * 1000, shared_models: [] } }, home)
    const hy4 = readFreeQuota(site, home)[keys[0]]["hy4.1-flash"]
    assert.equal(hy4.percent, 100)
    assert.equal(hy4.resetAt, reset * 1000)

    // 再次记录新模型时清掉已过期的旧条目
    const all2 = readFreeQuota(site, home)
    all2[keys[0]]["stale-model"] = { model: "stale-model", percent: 5, resetAt: 1000 }
    writeFreeQuota(site, all2, home)
    recordFreeQuota(site, a, { quota: { model: "hy4.1-flash", percent: 20, reset_at: String(reset), shared_models: [] } }, home)
    const mine = readFreeQuota(site, home)[keys[0]]
    assert.equal(mine["stale-model"], undefined)
    assert.equal(mine["hy4.1-flash"].percent, 20)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("freeQuotaWindow / freeQuotaWindows：窗口名用目录显示名、百分比、重置时间、models 含公开 id，按模型名排序并跳过已覆盖与过期", () => {
  const site = SITES["workbuddy-ai"]
  const a = { type: "oauth", uid: "u-free-window", accountId: "me@example.com" }
  const home = tempHome()
  const now = Date.now()
  const reset = futureSec()
  try {
    const key = Object.keys(
      (() => {
        recordFreeQuota(site, a, { quota: { model: "kimi-k3.2-flash", percent: 0.4, reset_at: String(reset), shared_models: [] } }, home)
        return readFreeQuota(site, home)
      })(),
    )[0]
    const all = readFreeQuota(site, home)
    all[key]["hy4.1-flash"] = { model: "hy4.1-flash", percent: 12, resetAt: reset * 1000 }
    all[key]["deepseek-v4.1-flash"] = { model: "deepseek-v4.1-flash", percent: 30, resetAt: reset * 1000 }
    all[key]["old-model"] = { model: "old-model", percent: 50, resetAt: 1000 }
    writeFreeQuota(site, all, home)

    const catalog = [
      { id: "kimi-k3.2-flash", name: "Kimi K3.2 Flash" },
      { id: "hy4.1-flash", name: "Hy4.1 flash" },
    ]
    const wins = freeQuotaWindows(site, a, new Set(), now, home, catalog)
    assert.deepEqual(wins.map((w) => w.name), ["免费额度 · DeepSeek V4.1 Flash 1214", "免费额度 · Hy4.1 flash", "免费额度 · Kimi K3.2 Flash"])
    const kimi = wins.find((w) => w.name === "免费额度 · Kimi K3.2 Flash")
    assert.equal(kimi.used, 0.4)
    assert.equal(kimi.display, undefined)
    assert.equal(kimi.aside, true)
    assert.equal(kimi.span, 86400)
    assert.equal(kimi.resetsAt, new Date(reset * 1000).toISOString())
    assert.deepEqual(kimi.models, ["kimi-k3.2-flash"])
    const hy4 = wins.find((w) => w.name === "免费额度 · Hy4.1 flash")
    assert.equal(hy4.used, 12)
    // 没有目录显示名时退回模型 id
    assert.deepEqual(freeQuotaWindows(site, a, new Set(), now, home).map((w) => w.name), ["免费额度 · DeepSeek V4.1 Flash 1214", "免费额度 · hy4.1-flash", "免费额度 · kimi-k3.2-flash"])
    // 目录里的连字符名按宿主列表写法显示成空格
    assert.equal(freeWindowName(site, "kimi-k3.2-flash", [{ id: "kimi-k3.2-flash", name: "Kimi-K3.2-Flash" }]), "免费额度 · Kimi K3.2 Flash")
    // deepseek 的 raw id 带出公开 id，账本窗口覆盖任一 id 时不重复出窗
    const ds = wins.find((w) => w.name === "免费额度 · DeepSeek V4.1 Flash 1214")
    assert.deepEqual(ds.models, ["deepseek-v4.1-flash", "deepseek-v4.1-flash-1214"])
    assert.equal(freeQuotaWindows(site, a, new Set(["deepseek-v4.1-flash-1214"]), now, home, catalog).some((w) => w.name.includes("DeepSeek")), false)
    assert.equal(freeQuotaWindows(site, a, new Set(["kimi-k3.2-flash"]), now, home, catalog).some((w) => w.name.includes("Kimi")), false)
    // 另一个账号读不到
    assert.deepEqual(freeQuotaWindows(site, { type: "oauth", uid: "someone-else" }, new Set(), now, home), [])
    // 过期的直接返回 null
    assert.equal(freeQuotaWindow(site, { model: "old-model", percent: 50, resetAt: 1000 }, new Set(), now), null)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("rewritePayload / normalizeSuccessResponse：onUsage 在 model 未改动时也触发，且不改变返回语义", async () => {
  const site = SITES["workbuddy-ai"]
  const quota = { model: "kimi-k3.2-flash", percent: 7, reset_at: String(futureSec()), shared_models: [] }
  const seen = []
  const payload = { model: "kimi-k3.2-flash", choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, quota } }
  assert.equal(rewritePayload(payload, "kimi-k3.2-flash", { site, onUsage: (u) => seen.push(u) }), false)
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].quota, quota)

  // SSE：每帧 model 与请求一致（不改写），最终 usage 帧仍交给 onUsage
  const sseSeen = []
  const input =
    'data: {"model":"kimi-k3.2-flash","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n' +
    `data: {"model":"kimi-k3.2-flash","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":2,"quota":${JSON.stringify(quota)}}}\n\n` +
    "data: [DONE]\n\n"
  const res = await normalizeSuccessResponse(new Response(streamOf([input]), { headers: { "content-type": "text/event-stream" } }), {
    requestedModel: "kimi-k3.2-flash",
    site,
    onUsage: (u) => sseSeen.push(u),
  })
  assert.equal(await res.text(), input)
  assert.equal(sseSeen.length, 1)
  assert.deepEqual(sseSeen[0].quota, quota)

  // JSON 只有 usage 没有 model：也解析并交给 onUsage，但响应原样返回（不重写）
  const jsonSeen = []
  const original = new Response(JSON.stringify({ choices: [], usage: { quota } }), { headers: { "content-type": "application/json" } })
  const out = await normalizeSuccessResponse(original, {
    requestedModel: "kimi-k3.2-flash",
    site,
    onUsage: (u) => jsonSeen.push(u),
  })
  assert.equal(out, original)
  assert.equal(jsonSeen.length, 1)
  assert.deepEqual(jsonSeen[0].quota, quota)
})

test("loader 成功响应把 usage.quota 落到状态文件，卡片窗口能读回", async () => {
  const { WorkBuddyAIAuthPlugin } = await import("../index.mjs")
  const site = SITES["workbuddy-ai"]
  const home = tempHome()
  const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
  process.env.USERPROFILE = home
  process.env.HOME = home
  const reset = futureSec()
  const quota = { model: "kimi-k3.2-flash", percent: 12, reset_at: String(reset), shared_models: [] }
  const upstream =
    'data: {"model":"kimi-k3.2-flash","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n' +
    `data: {"model":"kimi-k3.2-flash","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":2,"quota":${JSON.stringify(quota)}}}\n\n` +
    "data: [DONE]\n\n"
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response(streamOf([upstream]), { headers: { "content-type": "text/event-stream" } })
  try {
    const auth = {
      type: "oauth",
      access: "access-token",
      refresh: "refresh-token",
      uid: "u-free-loader",
      accountId: "me@example.com",
      domain: new URL(site.webBase).host,
      expires: Date.now() + 3600_000,
    }
    const hooks = await WorkBuddyAIAuthPlugin({ client: {} })
    const opts = await hooks.auth.loader(async () => auth)
    const res = await opts.fetch(`${site.endpoint}/v2/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "kimi-k3.2-flash", reasoning_effort: "high", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    assert.equal(res.status, 200)
    await res.text()
    const all = readFreeQuota(site, home)
    const key = Object.keys(all)[0]
    assert.equal(key, _internal.accountKeyOf(site, auth))
    assert.deepEqual(Object.values(all[key])[0], { model: "kimi-k3.2-flash", percent: 12, resetAt: reset * 1000 })
    const wins = freeQuotaWindows(site, auth, new Set(), Date.now(), home, [{ id: "kimi-k3.2-flash", name: "Kimi K3.2 Flash" }])
    assert.deepEqual(wins.map((w) => ({ name: w.name, used: w.used, aside: w.aside })), [{ name: "免费额度 · Kimi K3.2 Flash", used: 12, aside: true }])
    assert.equal(wins[0].display, undefined)
    assert.ok(freeQuotaPath(site, home).startsWith(home))
  } finally {
    globalThis.fetch = original
    process.env.USERPROFILE = saved.USERPROFILE
    process.env.HOME = saved.HOME
    rmSync(home, { recursive: true, force: true })
  }
})
