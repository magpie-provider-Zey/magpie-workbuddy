#!/usr/bin/env node
// Read-only live probe through the local 3426 shim.
// It only performs GET /v1/models; it never sends chat/completions, never consumes credits
// and never calls 3425 directly. Without --run it prints the plan and exits without network.
import { fileURLToPath } from "node:url"
import { resolve } from "node:path"

export const DEFAULT_BASE = "http://127.0.0.1:3426"

export function assertAllowedBase(base) {
  let url
  try {
    url = new URL(String(base))
  } catch {
    throw new Error(`probe-live: 非法 base：${String(base).slice(0, 120)}`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("probe-live: base 必须是 http(s)")
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1"
  if (loopback && url.port === "3425") {
    throw new Error("probe-live: 禁止直连 3425，请走 3426 shim（http://127.0.0.1:3426）")
  }
  return url
}

export function filterWorkBuddyModels(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : []
  return rows
    .map((row) => String(typeof row === "string" ? row : row?.id ?? "").trim())
    .filter((id) => id.startsWith("workbuddy/") || id.startsWith("workbuddy-ai/"))
}

export function planText(base = DEFAULT_BASE) {
  return [
    "probe-live: read-only check through the local 3426 shim.",
    `base: ${base}`,
    "request: GET /v1/models (no chat/completions, no credits consumed)",
    "rule: always go through 3426; never call 3425 directly.",
    "run manually only; not part of npm test or CI.",
    "usage: node scripts/probe-live.mjs --run [--base http://127.0.0.1:3426]",
  ].join("\n")
}

export async function probeLive({ base = DEFAULT_BASE, run = false, fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  if (!run) return { ran: false, ok: true, plan: planText(base), models: [] }
  const url = assertAllowedBase(base)
  const endpoint = `${String(base).replace(/\/+$/, "")}/v1/models`
  const response = await fetchImpl(endpoint, {
    method: "GET",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {}
  const models = filterWorkBuddyModels(payload)
  return { ran: true, ok: response.ok && models.length > 0, status: response.status, url: endpoint, models }
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isDirectRun) {
  const args = process.argv.slice(2)
  if (args.includes("--help") || args.includes("-h")) {
    console.log(planText())
    process.exit(0)
  }
  let base = DEFAULT_BASE
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--base" && args[index + 1]) base = args[index + 1]
  }
  const run = args.includes("--run")
  try {
    const result = await probeLive({ base, run })
    if (!result.ran) {
      console.log(result.plan)
      process.exit(0)
    }
    console.log(`status=${result.status} url=${result.url} workbuddy_models=${result.models.length}`)
    for (const id of result.models) console.log(`  ${id}`)
    if (!result.ok) process.exit(1)
  } catch (error) {
    console.log(`PROBE_FAILED ${error?.name ?? ""} ${String(error?.message ?? error).slice(0, 160)}`)
    process.exit(1)
  }
}
