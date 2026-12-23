// tests/runtime-refresh-catalog.test.mjs —— 秒级时间戳 / spareFree 回退 / 续期锁
//
// order 40：登录与续期给的秒级时间戳按毫秒读入，毫秒级保持原样。
// order 41：spareFree 复用目录缓存；列表读不到时回退上次读到的免费模型。
// order 43：renew 接 client.auth.lock；持锁重读采用别的进程轮换结果，
// 锁在 fn 之前失败时不续期（一次性 refresh token，plugins#2156），无锁宿主走旧路。
// 全部离线，fetch 全部是假的。
import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { SITES } from "../src/sites.mjs"
import { _internal } from "../src/workbuddy/runtime.mjs"
import { WorkBuddyAuthPlugin } from "../index.mjs"

const REFRESH = "/v2/plugin/auth/token/refresh"
const SUMMARY = "/billing/meter/get-user-resource-summary"
const CONFIG = "/v3/config"
const ok = (data) => new Response(JSON.stringify({ code: 0, msg: "ok", data }))
const later = () => Date.now() + 3600_000

function withFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  return () => {
    globalThis.fetch = original
  }
}

function resetRenew() {
  _internal.renewing.clear()
  _internal.renewed.clear()
}

// ── order 40：秒级 / 毫秒级时间戳 ──────────────────────────────────────

test("merge：expiresAt / refreshExpiresAt 秒级按 ×1000 读入，毫秒级原样", () => {
  const sec = Math.floor(Date.now() / 1000) + 3600
  const ms = sec * 1000
  const outSec = _internal.merge({ access: "old", refresh: "r0" }, {
    accessToken: "a1", refreshToken: "r1", expiresAt: sec, refreshExpiresAt: sec + 60,
  })
  assert.equal(outSec.expires, sec * 1000)
  assert.equal(outSec.refreshExpiresAt, (sec + 60) * 1000)
  const outMs = _internal.merge({ access: "old", refresh: "r0" }, {
    accessToken: "a2", expiresAt: ms, refreshExpiresAt: ms + 60_000,
  })
  assert.equal(outMs.expires, ms)
  assert.equal(outMs.refreshExpiresAt, ms + 60_000)
  // 秒级 refreshExpiresAt 不把账号误判为已过期的登录（refreshable 看 ms）
  assert.equal(outSec.refreshExpiresAt > Date.now(), true)
  // expiresAt 缺失或无效时用 expiresIn
  const before = Date.now()
  const outIn = _internal.merge({}, { accessToken: "a3", expiresAt: 0, expiresIn: 3600 })
  assert.ok(outIn.expires >= before + 3600 * 1000 && outIn.expires <= Date.now() + 3600 * 1000)
  assert.equal(_internal.atMs(String(sec)), sec * 1000)
  assert.equal(_internal.atMs(0), 0)
  assert.equal(_internal.atMs(null), 0)
})

test("readDesktop：登录文件里的秒级 expiresAt / refreshExpiresAt 读成毫秒", () => {
  const home = mkdtempSync(join(tmpdir(), "workbuddy-desktop-ts-"))
  const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  const dir = process.platform === "darwin" ? join(home, "Library", "Application Support", "CodeBuddyExtension")
    : process.platform === "win32" ? join(home, "AppData", "Local", "CodeBuddyExtension")
    : join(home, ".local", "share", "CodeBuddyExtension")
  const file = join(dir, "Data", "Public", "auth", SITES.workbuddy.authID + ".info")
  try {
    mkdirSync(dirname(file), { recursive: true })
    const sec = Math.floor(Date.now() / 1000) + 3600
    writeFileSync(file, JSON.stringify({
      auth: { accessToken: "desk-a", refreshToken: "desk-r", expiresAt: sec, refreshExpiresAt: sec + 60 },
      account: { uid: "d1", nickname: "D" },
    }))
    const got = _internal.readDesktop(SITES.workbuddy)
    assert.equal(got.expires, sec * 1000)
    assert.equal(got.refreshExpiresAt, (sec + 60) * 1000)
    // 毫秒级保持原样
    const ms = sec * 1000
    writeFileSync(file, JSON.stringify({
      auth: { accessToken: "desk-a", refreshToken: "desk-r", expiresAt: ms, refreshExpiresAt: ms + 60_000 },
      account: { uid: "d1", nickname: "D" },
    }))
    const gotMs = _internal.readDesktop(SITES.workbuddy)
    assert.equal(gotMs.expires, ms)
    assert.equal(gotMs.refreshExpiresAt, ms + 60_000)
  } finally {
    if (prev.HOME === undefined) delete process.env.HOME
    else process.env.HOME = prev.HOME
    if (prev.USERPROFILE === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = prev.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  }
})

// ── order 41：spareFree 缓存 + 失败回退 ───────────────────────────────

test("spareFree：有缓存模型列表时直接用，不读上游", async () => {
  const site = SITES.workbuddy
  const a = { access: "t", refresh: "r", expires: later(), uid: "u1", source: "oauth" }
  const windows = [{ name: "Credits" }]
  const models = [{ id: "deepseek-v4.1-flash-1214", free: true }, { id: "glm-5.3", free: false }]
  const got = await _internal.spareFree(site, a, windows, {
    cached: () => ({ models }),
    load: async () => {
      throw new Error("must not read upstream when cached")
    },
  })
  assert.deepEqual(got[0].notModels, ["deepseek-v4.1-flash-1214"])
})

test("spareFree：列表读不到时回退上次读到的免费模型；其它模型不算免费", async () => {
  const site = SITES.workbuddy
  const a = { access: "t", refresh: "r", expires: later(), uid: "u2", source: "oauth" }
  const seen = new Map()
  // 第一次读到列表：记住免费 id
  const first = await _internal.spareFree(site, a, [{ name: "Credits" }], {
    cached: () => undefined,
    load: async () => [{ id: "deepseek-v4.1-flash-1214", free: true }, { id: "gpt-5.5", free: false }],
    seen,
  })
  assert.deepEqual(first[0].notModels, ["deepseek-v4.1-flash-1214"])
  // 第二次读不到：用上次的免费 id，免费模型不被算成计费
  const second = await _internal.spareFree(site, a, [{ name: "Credits" }], {
    cached: () => undefined,
    load: async () => {
      throw new Error("503")
    },
    seen,
  })
  assert.deepEqual(second[0].notModels, ["deepseek-v4.1-flash-1214"])
  // 读到的列表没有免费模型：清掉旧记忆，不再沿用
  await _internal.spareFree(site, a, [{ name: "Credits" }], {
    cached: () => undefined,
    load: async () => [{ id: "gpt-5.5", free: false }],
    seen,
  })
  const fourth = await _internal.spareFree(site, a, [{ name: "Credits" }], {
    cached: () => undefined,
    load: async () => {
      throw new Error("503")
    },
    seen,
  })
  assert.equal(fourth[0].notModels, undefined)
})

test("usage：第二次读额度复用目录缓存，不再打 /v3/config", async () => {
  const calls = []
  const restore = withFetch(async (url) => {
    const u = new URL(String(url))
    calls.push(u.pathname)
    if (u.pathname === CONFIG) return ok({ agents: [{ name: "cli", models: ["deepseek-v4.1-flash"] }], models: [{ id: "deepseek-v4.1-flash", credits: "x0.00" }] })
    if (u.pathname === SUMMARY) return ok({ IsPaidUser: false, Packages: [{ CycleTotalCapacity: "560", CycleUsedCapacity: "560" }] })
    return new Response("", { status: 404 })
  })
  try {
    const hooks = await WorkBuddyAuthPlugin({ client: {} })
    const auth = { type: "oauth", access: "a", refresh: "r", expires: later(), uid: "u-cache", domain: "" }
    const first = await hooks.auth.usage(async () => auth)
    assert.deepEqual(first.windows[0].notModels, ["deepseek-v4.1-flash-1214"])
    assert.equal(calls.filter((p) => p === CONFIG).length, 1)
    const second = await hooks.auth.usage(async () => auth)
    assert.deepEqual(second.windows[0].notModels, ["deepseek-v4.1-flash-1214"])
    assert.equal(calls.filter((p) => p === CONFIG).length, 1, "TTL 内复用缓存目录")
  } finally {
    restore()
  }
})

// ── order 43：续期接 client.auth.lock ─────────────────────────────────

test("renew 持锁重读：另一进程已轮换的新 RT 被采用，不调用上游 refresh", async () => {
  resetRenew()
  const calls = []
  const restore = withFetch(async (url, init) => {
    calls.push({ path: new URL(String(url)).pathname, headers: new Headers(init?.headers) })
    return ok({ accessToken: "newer-still", refreshToken: "r3", expiresIn: 3600 })
  })
  try {
    const site = SITES.workbuddy
    const a = { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 30_000, uid: "u-lock", domain: "" }
    const held = { type: "oauth", access: "theirs", refresh: "r2", expires: later(), uid: "u-lock", domain: "" }
    const saved = []
    const client = {
      auth: {
        async lock(opts, fn) {
          assert.deepEqual(opts.path, { id: site.id })
          return fn(held)
        },
        async set(x) {
          saved.push(x)
        },
      },
    }
    const got = await _internal.fresh(site, client, a)
    assert.equal(got.access, "theirs")
    assert.equal(got.refresh, "r2")
    assert.equal(calls.filter((c) => c.path === REFRESH).length, 0, "已轮换则不再花 RT")
    assert.equal(saved.length, 0, "采用别人的结果不需要再保存")
  } finally {
    restore()
    resetRenew()
  }
})

test("renew 锁失败且未执行 fn：不续期、不调用上游 refresh，报错带 locked", async () => {
  resetRenew()
  const calls = []
  const restore = withFetch(async (url) => {
    calls.push(new URL(String(url)).pathname)
    return ok({ accessToken: "new", refreshToken: "r2", expiresIn: 3600 })
  })
  try {
    const site = SITES.workbuddy
    const a = { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 30_000, uid: "u-lockfail", domain: "" }
    const client = {
      auth: {
        async lock() {
          throw new Error("busy")
        },
        async set() {
          throw new Error("must not save")
        },
      },
    }
    // 还有 access token：保留旧 token 不续期
    const keptA = await _internal.fresh(site, client, a)
    assert.equal(keptA.access, "old")
    assert.equal(calls.filter((p) => p === REFRESH).length, 0, "拿不到锁不烧一次性 RT")
    // 没有 access token：抛错带 locked 文案
    resetRenew()
    const err = await _internal.fresh(site, client, { ...a, access: "", uid: "u-lockfail-2" }).catch((e) => e)
    assert.ok(err instanceof Error)
    assert.match(err.message, /renewal lock not taken/)
    assert.match(err.message, /kept/)
    assert.equal(calls.filter((p) => p === REFRESH).length, 0, "拿不到锁不烧一次性 RT")
  } finally {
    restore()
    resetRenew()
  }
})

test("auth.refresh 锁失败：抛错带上 not renewed，账号不被标记", async () => {
  resetRenew()
  const calls = []
  const restore = withFetch(async (url) => {
    calls.push(new URL(String(url)).pathname)
    return ok({ accessToken: "new", refreshToken: "r2", expiresIn: 3600 })
  })
  try {
    const hooks = await WorkBuddyAuthPlugin({
      client: {
        auth: {
          async lock() {
            const e = new Error("EBUSY")
            throw e
          },
        },
      },
    })
    const auth = { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 30_000, uid: "u-ref-lockfail", domain: "" }
    const e = await hooks.auth.refresh(auth, "workbuddy").catch((x) => x)
    assert.ok(e instanceof Error)
    assert.match(e.message, /WorkBuddy token refresh: renewal lock not taken/)
    assert.equal(e.signIn, undefined)
    assert.equal(calls.filter((p) => p === REFRESH).length, 0)
  } finally {
    restore()
    resetRenew()
  }
})

test("无 auth.lock 的宿主（OpenCode / 旧 magpie）仍走旧路续期", async () => {
  resetRenew()
  const calls = []
  const restore = withFetch(async (url, init) => {
    calls.push({ path: new URL(String(url)).pathname, headers: new Headers(init?.headers) })
    return ok({ accessToken: "new", refreshToken: "r2", expiresIn: 3600 })
  })
  try {
    const site = SITES.workbuddy
    const a = { type: "oauth", access: "old", refresh: "r1", expires: Date.now() + 30_000, uid: "u-nolock", domain: "" }
    // 没有 client.auth.lock，只有 set
    const saved = []
    const client = { auth: { set: async (x) => saved.push(x) } }
    const got = await _internal.fresh(site, client, a)
    assert.equal(got.access, "new")
    assert.equal(got.refresh, "r2")
    assert.equal(calls.filter((c) => c.path === REFRESH).length, 1)
    assert.equal(calls.find((c) => c.path === REFRESH).headers.get("x-refresh-token"), "r1")
    assert.equal(saved.length, 1)

    // 旧 magpie 的空壳 lock（不执行 fn）也按无锁旧路走：fn 没跑过视为没锁
    resetRenew()
    const stubClient = {
      auth: {
        lock: async () => ({ data: undefined }),
        set: async (x) => saved.push(x),
      },
    }
    const stubGot = await _internal.fresh(site, stubClient, { ...a, uid: "u-stublock" })
    assert.equal(stubGot.access, "new")
    assert.equal(calls.filter((c) => c.path === REFRESH).length, 2)
  } finally {
    restore()
    resetRenew()
  }
})

test("heldNewer：同账号且过期更晚才采用；旧记录或同 token 不采用", () => {
  const now = Date.now()
  const a = { type: "oauth", access: "old", refresh: "r1", uid: "u1", expires: now + 10_000 }
  const otherUid = { type: "oauth", access: "x", refresh: "r2", uid: "u2", expires: now + 20_000 }
  const sameUidNewer = { type: "oauth", access: "theirs", refresh: "r2", uid: "u1", expires: now + 20_000 }
  const sameUidOlder = { type: "oauth", access: "stale", refresh: "r0", uid: "u1", expires: now - 5_000 }
  assert.equal(_internal.heldNewer(a, otherUid), a)
  assert.equal(_internal.heldNewer(a, undefined), a)
  assert.equal(_internal.heldNewer(a, { ...a }), a)
  assert.equal(_internal.heldNewer(a, sameUidOlder), a, "旧记录不反向采用")
  const used = _internal.heldNewer(a, sameUidNewer)
  assert.equal(used.access, "theirs")
  assert.equal(used.refresh, "r2")
})

test("续期锁先于进程内单飞：宿主持锁调 auth.refresh 时，先来的请求不会死等锁", async () => {
  resetRenew()
  const calls = []
  const restore = withFetch(async (url) => {
    calls.push(new URL(String(url)).pathname)
    return ok({ accessToken: "new", refreshToken: "r2", expiresIn: 3600 })
  })
  try {
    const site = SITES.workbuddy
    const now = Date.now()
    const a = { type: "oauth", access: "old", refresh: "r1", expires: now + 20_000, uid: "u-order", domain: "" }
    // 模拟 host.js 的续期锁：第一次（请求）挂起等锁；宿主持锁后自身续期时重入，
    // 直接以当前存储（旧记录）跑 fn
    let hostHolds = false
    let releaseRequestLock
    let stored = { type: "oauth", access: "old", refresh: "r1", expires: a.expires, uid: a.uid, domain: "" }
    const client = {
      auth: {
        async lock(opts, fn) {
          if (hostHolds) return fn(stored)
          await new Promise((resolve) => {
            releaseRequestLock = resolve
          })
          return fn(stored)
        },
        async set(x) {
          stored = x.body
        },
      },
    }
    const request = _internal.fresh(site, client, a)
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(_internal.renewing.size, 0, "等锁时不先进进程内单飞")
    // 宿主持锁调 auth.refresh（重入锁直接执行 fn）
    hostHolds = true
    const host = await _internal.refreshed(site, { ...a }, client)
    assert.equal(host.access, "new")
    assert.equal(calls.filter((p) => p === REFRESH).length, 1)
    // 宿主保存后放锁：请求拿到锁，fn(held=新登录态) 直接采用，不再花 RT
    stored = { type: "oauth", access: "new", refresh: "r2", expires: now + 3600_000, uid: a.uid, domain: "" }
    hostHolds = false
    releaseRequestLock()
    const got = await request
    assert.equal(got.access, "new")
    assert.equal(calls.filter((p) => p === REFRESH).length, 1, "请求拿到锁后采用已续的登录态，不再花 RT")
  } finally {
    restore()
    resetRenew()
  }
})
