// src/catalog-cache.mjs —— 模型目录缓存的 TTL + single-flight + last-good
//
// 目录读取（/v3/config 与 scoped 目录）不该在每次钩子调用时都打上游：
//   · TTL 内直接复用（默认 60 秒，可用 WORKBUDDY_CATALOG_TTL_MS 改）；
//   · 同 key 的并发读取合并成一次（single-flight），等待者拿同一个 Promise；
//   · TTL 过期后读取失败：仍在 last-good 窗口（默认 5 分钟）内就返回上一次成功的值，
//     不让卡片/聊天因为一次抖动掉回静态表；
//   · **失败不缓存**：下一次调用会重新尝试，last-good 窗口过后仍失败就把错误抛回去。
// key 应是账号身份的哈希（不要放明文 key/token）；缓存只活在单个插件实例里。

function envNumber(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

export const DEFAULT_CATALOG_TTL_MS = 60_000
export const DEFAULT_CATALOG_STALE_MS = 5 * 60_000
export const DEFAULT_CACHE_LIMIT = 64

export function createCatalogCache({
  ttlMs = envNumber("WORKBUDDY_CATALOG_TTL_MS", DEFAULT_CATALOG_TTL_MS),
  staleTtlMs = envNumber("WORKBUDDY_CATALOG_STALE_MS", DEFAULT_CATALOG_STALE_MS),
  limit = DEFAULT_CACHE_LIMIT,
  now = Date.now,
} = {}) {
  if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs < 0) {
    throw new TypeError(`createCatalogCache: ttlMs 必须是非负有限数字，收到 ${ttlMs}`)
  }
  if (typeof staleTtlMs !== "number" || !Number.isFinite(staleTtlMs) || staleTtlMs < 0) {
    throw new TypeError(`createCatalogCache: staleTtlMs 必须是非负有限数字，收到 ${staleTtlMs}`)
  }
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new TypeError(`createCatalogCache: limit 必须是正整数，收到 ${limit}`)
  }
  if (typeof now !== "function") throw new TypeError("createCatalogCache: now 必须是函数")

  /** @type {Map<string, { value: unknown, at: number, stale: boolean }>} */
  const entries = new Map()
  /** @type {Map<string, Promise<unknown>>} */
  const inflight = new Map()
  let staleHits = 0

  function assertKey(key) {
    if (typeof key !== "string" || key.trim() === "") {
      throw new TypeError("catalog cache 的 key 必须是非空字符串（用账号身份哈希，不要放明文凭据）")
    }
  }

  function touch(key, entry) {
    entries.delete(key)
    entries.set(key, entry)
    while (entries.size > limit) entries.delete(entries.keys().next().value)
  }

  return {
    /**
     * 读一个 key；未命中或 fresh=true 时调用 loader，并发合并。
     * @param {string} key
     * @param {() => unknown | Promise<unknown>} loader
     * @param {{ fresh?: boolean, allowStale?: boolean }} [options]
     */
    read(key, loader, { fresh = false, allowStale = true } = {}) {
      assertKey(key)
      if (typeof loader !== "function") throw new TypeError("catalog cache 的 loader 必须是函数")

      const at = now()
      const entry = entries.get(key)
      if (!fresh && entry && at - entry.at < ttlMs) return Promise.resolve(entry.value)

      const pending = inflight.get(key)
      if (pending) return pending

      let task = Promise.resolve()
        .then(loader)
        .then(
          (value) => {
            touch(key, { value, at: now(), stale: false })
            return value
          },
          (error) => {
            const cached = entries.get(key)
            if (allowStale && cached && now() - cached.at <= ttlMs + staleTtlMs) {
              cached.stale = true
              staleHits += 1
              return cached.value
            }
            // 失败不缓存：不写 entries，下一次调用重新执行 loader
            throw error
          },
        )
        .finally(() => {
          if (inflight.get(key) === task) inflight.delete(key)
        })
      inflight.set(key, task)
      return task
    },

    /**
     * 不触发 loader 的只读查看：TTL 内有值则返回，否则 undefined。
     * @param {string} key
     */
    peek(key) {
      assertKey(key)
      const entry = entries.get(key)
      if (!entry) return undefined
      return now() - entry.at < ttlMs ? entry.value : undefined
    },

    clear(key) {
      if (key === undefined) {
        entries.clear()
        return
      }
      assertKey(key)
      entries.delete(key)
    },

    get size() {
      return entries.size
    },

    get pending() {
      return inflight.size
    },

    get staleHits() {
      return staleHits
    },

    isStale(key) {
      return entries.get(key)?.stale === true
    },
  }
}
