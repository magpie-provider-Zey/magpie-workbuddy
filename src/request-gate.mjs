// src/request-gate.mjs —— 按账号的请求节流、429 冷却与风控指数退避
//
// 同一账号在一瞬间并发打多个请求时，上游更容易回 429 或 403 风控；宿主重试又会继续撞。
// 这里把「上一个请求起点 + 最小间隔」串起来（默认 100ms，可用 WORKBUDDY_MIN_INTERVAL_MS
// 设为 0 关闭），并在收到 429 / 403 风控后开一个本地冷却窗口：
//   · 429：优先用上游 Retry-After（秒或 HTTP 日期），没有就用默认 60 秒，封顶 30 分钟；
//   · 403 风控：30 秒起，连续命中翻倍，封顶 10 分钟，成功一次清零；
//   · 冷却期内 check() 返回阻断信息，调用方直接回 429/503，不发上游；
//   · 状态按账号 key 隔离，一把 key 触发冷却不会冻结别的账号。

function envNumber(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

export const DEFAULT_MIN_INTERVAL_MS = 100
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000
export const DEFAULT_MAX_RATE_LIMIT_COOLDOWN_MS = 30 * 60_000
export const DEFAULT_RISK_COOLDOWN_MS = 30_000
export const DEFAULT_MAX_RISK_COOLDOWN_MS = 10 * 60_000

export function retryAfterMs(value, now = Date.now) {
  if (value === undefined || value === null) return 0
  const raw = String(value).trim()
  if (!raw) return 0
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Math.ceil(Number(raw) * 1000))
  const at = Date.parse(raw)
  if (Number.isNaN(at)) return 0
  return Math.max(0, at - Number(now()))
}

function abortReasonOf(signal) {
  if (signal?.reason !== undefined) return signal.reason
  return new DOMException("The operation was aborted.", "AbortError")
}

function sleepWithSignal(ms, signal, sleep) {
  if (signal?.aborted) return Promise.reject(abortReasonOf(signal))
  if (!(ms > 0)) return Promise.resolve()
  if (typeof sleep === "function") return Promise.resolve(sleep(ms))
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      signal?.removeEventListener?.("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(abortReasonOf(signal))
    }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}

export function createRequestGate({
  minIntervalMs = envNumber("WORKBUDDY_MIN_INTERVAL_MS", DEFAULT_MIN_INTERVAL_MS),
  rateLimitCooldownMs = envNumber("WORKBUDDY_RATE_LIMIT_COOLDOWN_MS", DEFAULT_RATE_LIMIT_COOLDOWN_MS),
  maxRateLimitCooldownMs = envNumber("WORKBUDDY_MAX_RATE_LIMIT_COOLDOWN_MS", DEFAULT_MAX_RATE_LIMIT_COOLDOWN_MS),
  riskCooldownMs = envNumber("WORKBUDDY_RISK_COOLDOWN_MS", DEFAULT_RISK_COOLDOWN_MS),
  maxRiskCooldownMs = envNumber("WORKBUDDY_MAX_RISK_COOLDOWN_MS", DEFAULT_MAX_RISK_COOLDOWN_MS),
  now = Date.now,
  sleep = null,
} = {}) {
  const states = new Map()

  function assertKey(key) {
    if (typeof key !== "string" || key.trim() === "") {
      throw new TypeError("request gate key must be a non-empty account identity")
    }
  }

  function stateOf(key) {
    assertKey(key)
    let state = states.get(key)
    if (!state) {
      state = {
        chain: Promise.resolve(),
        lastStartAt: -Infinity,
        rateUntil: 0,
        riskUntil: 0,
        riskStreak: 0,
        riskLastAt: 0,
      }
      states.set(key, state)
    }
    return state
  }

  function activeCooldown(state, at) {
    const riskLeft = Math.max(0, state.riskUntil - at)
    const rateLeft = Math.max(0, state.rateUntil - at)
    if (riskLeft > 0 && riskLeft >= rateLeft) return { kind: "risk_control", left: riskLeft }
    if (rateLeft > 0) return { kind: "rate_limit", left: rateLeft }
    return null
  }

  return {
    /** 等这个账号可以发下一个请求；同一账号的起点按 minIntervalMs 串开。 */
    async acquire(key, { signal } = {}) {
      if (signal?.aborted) throw abortReasonOf(signal)
      const state = stateOf(key)
      const previous = state.chain
      let release
      state.chain = new Promise((resolve) => {
        release = resolve
      })
      try {
        await previous
        const wait = Math.max(0, state.lastStartAt + minIntervalMs - now())
        if (wait > 0) await sleepWithSignal(wait, signal, sleep)
        state.lastStartAt = now()
      } finally {
        release()
      }
    },

    /** 本地冷却检查；没有冷却返回 { limited: false }。 */
    check(key) {
      const state = stateOf(key)
      const at = now()
      const cooldown = activeCooldown(state, at)
      if (!cooldown) return { limited: false }
      const retryAfterSec = Math.max(1, Math.ceil(cooldown.left / 1000))
      if (cooldown.kind === "risk_control") {
        return {
          limited: true,
          kind: "risk_control",
          status: 503,
          retryAfterSec,
          retryAfterMs: cooldown.left,
        }
      }
      return {
        limited: true,
        kind: "rate_limit",
        status: 429,
        retryAfterSec,
        retryAfterMs: cooldown.left,
      }
    },

    /** 记一次 429：用 Retry-After（秒/日期）或默认值，夹在 [1s, max] 内。 */
    noteRateLimit(key, retryAfter) {
      const state = stateOf(key)
      const at = now()
      const parsed = typeof retryAfter === "number" ? Math.max(0, retryAfter) : retryAfterMs(retryAfter, now)
      const base = parsed > 0 ? parsed : rateLimitCooldownMs
      const cap = Math.max(0, maxRateLimitCooldownMs)
      const cooldown = Math.min(cap, Math.max(1000, base))
      state.rateUntil = Math.max(state.rateUntil, at + cooldown)
      return Math.max(0, state.rateUntil - at)
    },

    /** 记一次 403 风控：30s 起指数退避，成功一次清零。 */
    noteRisk(key) {
      const state = stateOf(key)
      const at = now()
      if (at - state.riskLastAt > Math.max(riskCooldownMs * 2, 60_000)) state.riskStreak = 0
      state.riskStreak += 1
      state.riskLastAt = at
      const base = Math.max(0, riskCooldownMs)
      const cap = Math.max(base, maxRiskCooldownMs)
      const cooldown = Math.min(cap, base * 2 ** (state.riskStreak - 1))
      state.riskUntil = Math.max(state.riskUntil, at + cooldown)
      return Math.max(0, state.riskUntil - at)
    },

    noteSuccess(key) {
      const state = stateOf(key)
      state.riskStreak = 0
      state.riskLastAt = 0
    },

    remaining(key) {
      const state = stateOf(key)
      const cooldown = activeCooldown(state, now())
      return cooldown ? cooldown.left : 0
    },

    reset(key) {
      if (key === undefined) {
        states.clear()
        return
      }
      states.delete(key)
    },

    snapshot(key) {
      const state = stateOf(key)
      return {
        minIntervalMs,
        rateLimitCooldownMs,
        maxRateLimitCooldownMs,
        riskCooldownMs,
        maxRiskCooldownMs,
        lastStartAt: state.lastStartAt,
        rateUntil: state.rateUntil,
        riskUntil: state.riskUntil,
        riskStreak: state.riskStreak,
      }
    },
  }
}
