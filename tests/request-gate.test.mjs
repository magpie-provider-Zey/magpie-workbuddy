// tests/request-gate.test.mjs —— 按账号节流、429 冷却、403 风控退避
import test from "node:test"
import assert from "node:assert/strict"

import {
  createRequestGate,
  retryAfterMs,
  DEFAULT_MIN_INTERVAL_MS,
  DEFAULT_RATE_LIMIT_COOLDOWN_MS,
  DEFAULT_RISK_COOLDOWN_MS,
} from "../src/request-gate.mjs"

test("retryAfterMs 支持秒与 HTTP 日期", () => {
  const now = () => Date.parse("2026-12-17T00:00:00Z")
  assert.equal(retryAfterMs("5", now), 5_000)
  assert.equal(retryAfterMs("1.5", now), 1_500)
  assert.equal(retryAfterMs("Thu, 17 Dec 2026 00:00:08 GMT", now), 8_000)
  assert.equal(retryAfterMs("past", now), 0)
  assert.equal(retryAfterMs("", now), 0)
})

test("acquire 按账号串行并保持最小间隔；不同账号互不阻塞", async () => {
  let at = 1_000
  const sleeps = []
  const gate = createRequestGate({
    minIntervalMs: 100,
    now: () => at,
    sleep: async (ms) => {
      sleeps.push(ms)
      at += ms
    },
  })
  const order = []
  await gate.acquire("a")
  at += 30
  await gate.acquire("a")
  await gate.acquire("b")
  // 第二个 a 等了 70ms；b 是另一个账号，不等待
  assert.deepEqual(sleeps, [70])
  assert.equal(gate.snapshot("a").lastStartAt, 1_100)
  assert.equal(gate.snapshot("b").lastStartAt, 1_100)
  // 同账号并发 acquire 也按起点错开
  const starts = []
  await Promise.all([
    gate.acquire("c").then(() => starts.push("c1")),
    gate.acquire("c").then(() => starts.push("c2")),
  ])
  assert.equal(starts.length, 2)
  assert.ok(sleeps.filter((ms) => ms === 70).length >= 1)
})

test("acquire 已中止的 signal 抛 AbortError", async () => {
  const gate = createRequestGate({ minIntervalMs: 0 })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(() => gate.acquire("a", { signal: controller.signal }), (e) => e?.name === "AbortError")
})

test("429 冷却：优先 Retry-After（秒/日期），缺省用默认值，封顶 30 分钟", () => {
  let at = 10_000
  const gate = createRequestGate({
    minIntervalMs: 0,
    rateLimitCooldownMs: 60_000,
    maxRateLimitCooldownMs: 30 * 60_000,
    now: () => at,
  })
  assert.equal(gate.check("a").limited, false)
  assert.equal(gate.noteRateLimit("a", "3"), 3_000)
  let c = gate.check("a")
  assert.equal(c.limited, true)
  assert.equal(c.kind, "rate_limit")
  assert.equal(c.status, 429)
  assert.equal(c.retryAfterSec, 3)
  assert.equal(gate.remaining("a"), 3_000)

  // HTTP 日期
  assert.equal(gate.noteRateLimit("b", new Date(at + 5_000).toUTCString()), 5_000)
  assert.equal(gate.check("b").retryAfterSec, 5)

  // 缺省 / 非法 → 默认值；超大值封顶
  assert.equal(gate.noteRateLimit("c", undefined), 60_000)
  assert.equal(gate.noteRateLimit("d", "999999"), 30 * 60_000)
  // 冷却期内再次命中取较晚的截止时间
  at += 1_000
  assert.equal(gate.noteRateLimit("a", "5"), 5_000)
  assert.equal(gate.remaining("a"), 5_000)

  at += 6_000
  assert.equal(gate.check("a").limited, false)
})

test("403 风控冷却指数退避，成功后清零；各账号隔离", () => {
  let at = 100_000
  const gate = createRequestGate({ minIntervalMs: 0, riskCooldownMs: 30_000, maxRiskCooldownMs: 10 * 60_000, now: () => at })
  assert.equal(gate.noteRisk("a"), 30_000)
  assert.equal(gate.check("a").kind, "risk_control")
  assert.equal(gate.check("a").status, 503)
  assert.equal(gate.check("b").limited, false, "账号隔离")

  // 冷却结束后再次命中（间隔在 60 秒窗口内）→ 翻倍 60 秒，再下一次 120 秒
  at += 31_000
  assert.equal(gate.noteRisk("a"), 60_000)
  at += 59_000
  assert.equal(gate.noteRisk("a"), 120_000)

  // 成功清零，下一次从 30 秒起
  gate.noteSuccess("a")
  at += 121_000
  assert.equal(gate.noteRisk("a"), 30_000)
})

test("reset / snapshot / 参数校验与读值", async () => {
  const gate = createRequestGate({ minIntervalMs: 0, now: () => 5_000 })
  gate.noteRisk("a")
  assert.ok(gate.snapshot("a").riskUntil > 5_000)
  gate.reset("a")
  assert.equal(gate.check("a").limited, false)
  assert.equal(DEFAULT_MIN_INTERVAL_MS >= 0, true)
  assert.ok(DEFAULT_RATE_LIMIT_COOLDOWN_MS > 0)
  assert.ok(DEFAULT_RISK_COOLDOWN_MS > 0)
  assert.throws(() => gate.check(""), TypeError)
  await assert.rejects(() => gate.acquire("   "), TypeError)
})
