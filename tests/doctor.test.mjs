// tests/doctor.test.mjs —— 只读体检脚本与 3426 只读探活脚本
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { runDoctor, versionAtLeast } from "../scripts/doctor.mjs"
import { probeLive, filterWorkBuddyModels, planText, assertAllowedBase, DEFAULT_BASE } from "../scripts/probe-live.mjs"

const ROOT = resolve(import.meta.dirname, "..")

test("versionAtLeast 比较语义化版本", () => {
  assert.equal(versionAtLeast("22.19.0", "22.19.0"), true)
  assert.equal(versionAtLeast("22.20.1", "22.19.0"), true)
  assert.equal(versionAtLeast("22.18.9", "22.19.0"), false)
  assert.equal(versionAtLeast("23.0.0", "22.19.0"), true)
})

test("runDoctor：插件根目录全过，且全程不发网络、不输出凭据", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => {
    throw new Error("doctor 不应发网络请求")
  }
  try {
    const { checks, failures } = await runDoctor({ root: ROOT, home: join(tmpdir(), "no-such-home-workbuddy-doctor") })
    assert.deepEqual(failures, [])
    assert.ok(checks.length > 20)
    const text = checks.map((c) => c.label).join("\n")
    assert.match(text, /growth_center 默认关闭/)
    assert.match(text, /README 记录 12-17 指纹/)
    assert.match(text, /workbuddy-ai 公开模型 id 映射正确/)
    assert.match(text, /AI 限量表含新公开 id/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("runDoctor：账号库只读统计，不把 token 写进输出", async () => {
  const home = await mkdtemp(join(tmpdir(), "workbuddy-doctor-"))
  const dir = join(home, ".config", "magpie")
  await mkdir(dir, { recursive: true })
  const secret = "Bearer supersecrettoken123456"
  const now = Date.parse("2026-12-17T10:00:00Z")
  await writeFile(
    join(dir, "plugin-auth.json"),
    JSON.stringify({
      workbuddy: { type: "oauth", access: secret, expires: now + 3600_000 },
      "workbuddy-ai#2": { type: "oauth", access: secret, expires: now - 1000 },
    }),
    "utf8",
  )
  try {
    const { checks, failures } = await runDoctor({ root: ROOT, home, now: () => now })
    assert.deepEqual(failures, [])
    const all = checks.map((c) => `${c.label} ${c.reason}`).join("\n")
    assert.match(all, /2 个账号（过期 1，7 天内到期 1，未设到期 0）/)
    assert.equal(all.includes("supersecrettoken123456"), false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("probe-live：默认只打印计划不联网；只走 3426，拒绝直连 3425", async () => {
  let called = 0
  const fakeFetch = async () => {
    called += 1
    throw new Error("no network expected")
  }
  const dry = await probeLive({ run: false, fetchImpl: fakeFetch })
  assert.equal(dry.ran, false)
  assert.equal(dry.ok, true)
  assert.deepEqual(dry.models, [])
  assert.match(dry.plan, /3426/)
  assert.match(dry.plan, /never call 3425/)
  assert.equal(called, 0)
  assert.equal(DEFAULT_BASE, "http://127.0.0.1:3426")
  assert.match(planText(), /GET \/v1\/models/)
  assert.throws(() => assertAllowedBase("http://127.0.0.1:3425"), /禁止直连 3425/)
  assert.throws(() => assertAllowedBase("ftp://x"), /http/)
  assert.throws(() => assertAllowedBase("not a url"), /非法 base/)
})

test("probe-live：--run 只发 GET /v1/models 并过滤两区模型", async () => {
  const seen = []
  const fakeFetch = async (url, init) => {
    seen.push({ url, init })
    return Response.json({
      data: [
        { id: "workbuddy/deepseek-v4.1-flash" },
        { id: "workbuddy-ai/deepseek-v4.1-flash" },
        { id: "other/model" },
        "workbuddy-ai/glm-5.3",
      ],
    })
  }
  const result = await probeLive({ run: true, fetchImpl: fakeFetch })
  assert.equal(result.ran, true)
  assert.equal(result.ok, true)
  assert.equal(result.status, 200)
  assert.equal(result.url, "http://127.0.0.1:3426/v1/models")
  assert.deepEqual(result.models, [
    "workbuddy/deepseek-v4.1-flash",
    "workbuddy-ai/deepseek-v4.1-flash",
    "workbuddy-ai/glm-5.3",
  ])
  assert.equal(seen.length, 1)
  assert.equal(seen[0].init.method, "GET")
  assert.match(seen[0].init.headers.accept, /json/)
})

test("probe-live：非 2xx / 空目录 / 坏 JSON / 请求异常都如实报告失败", async () => {
  const bad = await probeLive({
    run: true,
    fetchImpl: async () => new Response("down", { status: 503 }),
  })
  assert.equal(bad.ran, true)
  assert.equal(bad.ok, false)
  assert.equal(bad.status, 503)
  assert.deepEqual(bad.models, [])

  const empty = await probeLive({
    run: true,
    fetchImpl: async () => Response.json({ data: [{ id: "other/model" }] }),
  })
  assert.equal(empty.ok, false)
  assert.deepEqual(empty.models, [])

  const badJson = await probeLive({
    run: true,
    fetchImpl: async () => new Response("not json", { status: 200 }),
  })
  assert.equal(badJson.ok, false)
  assert.deepEqual(badJson.models, [])

  await assert.rejects(
    () =>
      probeLive({
        run: true,
        fetchImpl: async () => {
          throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })
        },
      }),
    /ECONNREFUSED/,
  )
  assert.deepEqual(filterWorkBuddyModels({ models: ["workbuddy/x", "kbot/y"] }), ["workbuddy/x"])
  assert.deepEqual(filterWorkBuddyModels(null), [])
})
