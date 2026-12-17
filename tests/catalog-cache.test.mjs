// tests/catalog-cache.test.mjs —— 目录缓存 TTL + single-flight + last-good；model-context 失败不缓存
import test from "node:test"
import assert from "node:assert/strict"

import { createCatalogCache } from "../src/catalog-cache.mjs"
import { createModelContext } from "../src/model-context.mjs"
import { SITES } from "../src/sites.mjs"

test("catalog cache：TTL 内命中，过期重读，fresh 强制重读", async () => {
  let at = 1_000
  let loads = 0
  const cache = createCatalogCache({ ttlMs: 100, staleTtlMs: 200, now: () => at })
  const loader = async () => ({ n: ++loads })

  assert.deepEqual(await cache.read("k", loader), { n: 1 })
  assert.deepEqual(await cache.read("k", loader), { n: 1 })
  assert.equal(loads, 1)
  at += 101
  assert.deepEqual(await cache.read("k", loader), { n: 2 })
  assert.deepEqual(await cache.read("k", loader, { fresh: true }), { n: 3 })
  assert.equal(loads, 3)
})

test("catalog cache：同 key 并发只执行一次，等待者拿同一个结果", async () => {
  let loads = 0
  let release
  const gatePromise = new Promise((resolve) => {
    release = resolve
  })
  const cache = createCatalogCache({ ttlMs: 1_000, now: () => 0 })
  const loader = async () => {
    loads += 1
    await gatePromise
    return ["m1", "m2"]
  }
  const calls = [cache.read("k", loader), cache.read("k", loader), cache.read("k", loader, { fresh: true })]
  assert.equal(cache.pending, 1)
  release()
  const results = await Promise.all(calls)
  assert.equal(loads, 1)
  for (const r of results) assert.deepEqual(r, ["m1", "m2"])
  assert.equal(cache.pending, 0)
})

test("catalog cache：失败不缓存，下一次调用会重试", async () => {
  let at = 0
  let loads = 0
  const cache = createCatalogCache({ ttlMs: 100, staleTtlMs: 100, now: () => at })
  await assert.rejects(
    () =>
      cache.read("k", async () => {
        loads += 1
        throw new Error("boom")
      }),
    /boom/,
  )
  assert.equal(cache.size, 0)
  await assert.rejects(
    () =>
      cache.read("k", async () => {
        loads += 1
        throw new Error("boom")
      }),
    /boom/,
  )
  assert.equal(loads, 2, "失败不能被缓存成结果")
  assert.equal(cache.size, 0)
})

test("catalog cache：TTL 过期失败回退 last-good（stale），窗口过后抛错；失败不缓存", async () => {
  let at = 0
  let loads = 0
  let fail = false
  const cache = createCatalogCache({ ttlMs: 100, staleTtlMs: 200, now: () => at })
  const loader = async () => {
    loads += 1
    if (fail) throw new Error("down")
    return { version: loads }
  }
  assert.deepEqual(await cache.read("k", loader), { version: 1 })
  fail = true
  at = 150
  assert.deepEqual(await cache.read("k", loader), { version: 1 })
  assert.equal(cache.isStale("k"), true)
  assert.equal(cache.staleHits, 1)
  assert.equal(loads, 2)

  // 下一次仍会重试 loader（失败没有被缓存）
  assert.deepEqual(await cache.read("k", loader), { version: 1 })
  assert.equal(loads, 3)

  // 超过 last-good 窗口后抛错
  at = 301
  await assert.rejects(() => cache.read("k", loader), /down/)
  assert.equal(loads, 4)

  // allowStale=false 时即使有 last-good 也直接抛错（FREE_ONLY 用）
  at = 150
  cache.clear("k")
  fail = false
  at = 0
  await cache.read("k", loader) // version 5 at t=0
  fail = true
  at = 150
  await assert.rejects(() => cache.read("k", loader, { allowStale: false }), /down/)
})

test("catalog cache：key 校验、limit 淘汰、clear 与参数校验", async () => {
  assert.throws(() => createCatalogCache({ ttlMs: -1 }), TypeError)
  assert.throws(() => createCatalogCache({ staleTtlMs: Infinity }), TypeError)
  assert.throws(() => createCatalogCache({ limit: 0 }), TypeError)
  assert.throws(() => createCatalogCache({ now: 1 }), TypeError)

  const cache = createCatalogCache({ ttlMs: 1_000, limit: 2, now: () => 0 })
  await cache.read("a", async () => 1)
  await cache.read("b", async () => 2)
  await cache.read("c", async () => 3)
  assert.equal(cache.size, 2)
  assert.throws(() => cache.read("", async () => 1), TypeError)
  assert.throws(() => cache.read("a", 1), TypeError)
  cache.clear("b")
  assert.equal(cache.size, 1)
  cache.clear()
  assert.equal(cache.size, 0)
})

test("model-context：坏 JSON / 缺文件不缓存，成功后 last-good 兜底", () => {
  let at = 1_000
  let calls = 0
  let reply = JSON.stringify({ providers: { a: { models: [{ id: "m-old", limit: { context: 4096 } }] } } })
  const ctx = createModelContext({
    readFile: () => {
      calls += 1
      if (reply instanceof Error) throw reply
      return reply
    },
    cacheMs: 100,
    now: () => at,
  })

  assert.equal(ctx.contextOf("m-old"), 4096)
  assert.equal(calls, 1)
  // TTL 内不重读
  assert.equal(ctx.contextOf("m-old"), 4096)
  assert.equal(calls, 1)

  // TTL 过期后坏 JSON：保留 last-good，且不缓存失败
  at += 101
  reply = "{ bad json"
  assert.equal(ctx.contextOf("m-old"), 4096)
  assert.equal(calls, 2)
  assert.ok(ctx.lastError)
  assert.equal(ctx.contextOf("m-old"), 4096)
  assert.equal(calls, 3, "坏 JSON 不能被缓存")

  // 恢复后读到新值
  reply = JSON.stringify({ providers: { a: { models: [{ id: "m-new", limit: { context: 8192 } }] } } })
  assert.equal(ctx.contextOf("m-new"), 8192)
  assert.equal(ctx.contextOf("m-old", { fallback: 111 }), 111)
  assert.equal(ctx.lastError, null)
})

test("model-context：首次读取缺失文件不缓存失败，下一次会重试", () => {
  let calls = 0
  const ctx = createModelContext({
    readFile: () => {
      calls += 1
      if (calls === 1) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
      return JSON.stringify({ models: [{ id: "m1", limit: { context: 2048 } }] })
    },
    cacheMs: 10_000,
    now: () => 100,
  })
  assert.equal(ctx.contextOf("m1", { fallback: 7 }), 7)
  assert.equal(ctx.contextOf("m1"), 2048)
  assert.equal(calls, 2)
})

test("运行时 provider.models：并发 single-flight；失败后回退 last-good（两区）", async () => {
  const { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin } = await import("../index.mjs")
  const KEY = "ck_test0000000000abcdefgh"
  const config = {
    code: 0,
    data: {
      agents: [{ name: "cli", models: ["glm-live"] }],
      models: [{ id: "glm-live", name: "GLM Live", maxInputTokens: 1000, maxOutputTokens: 32000, credits: "x0.00" }],
    },
  }
  for (const [plugin, site] of [
    [WorkBuddyAuthPlugin, SITES.workbuddy],
    [WorkBuddyAIAuthPlugin, SITES["workbuddy-ai"]],
  ]) {
    let fetchCount = 0
    let fail = false
    let release
    const wait = new Promise((resolve) => {
      release = resolve
    })
    const original = globalThis.fetch
    globalThis.fetch = async (url) => {
      fetchCount += 1
      if (String(url).endsWith("/v3/config")) {
        await wait
        if (fail) return new Response("down", { status: 502 })
        return Response.json(config)
      }
      return new Response("unexpected", { status: 500 })
    }
    try {
      const hooks = await plugin({ client: {} })
      const provider = { id: site.id, models: { builtin: { id: "builtin" } } }
      const auth = { type: "api", key: KEY }
      const all = [hooks.provider.models(provider, { auth }), hooks.provider.models(provider, { auth }), hooks.provider.models(provider, { auth })]
      release()
      const results = await Promise.all(all)
      assert.equal(fetchCount, 1, "同账号并发只读一次目录")
      for (const r of results) assert.deepEqual(Object.keys(r), ["glm-live"])

      // 上游抖动：last-good 返回旧目录而不是掉回静态表；失败不缓存 → 再调用会重试
      fail = true
      const stale = await hooks.provider.models(provider, { auth })
      assert.deepEqual(Object.keys(stale), ["glm-live"])
      const before = fetchCount
      await hooks.provider.models(provider, { auth })
      assert.equal(fetchCount, before + 1, "last-good 命中后仍会重试上游")
    } finally {
      globalThis.fetch = original
    }
  }
})
