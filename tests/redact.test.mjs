// tests/redact.test.mjs —— 错误消息 / 日志 / 响应摘要的凭据脱敏
import test from "node:test"
import assert from "node:assert/strict"

import { redactText, redactHeaders, redactValue } from "../src/redact.mjs"

test("redactText 擦掉 Bearer / Basic / JWT", () => {
  assert.equal(redactText("Authorization: Bearer abcdef123456"), "Authorization: [REDACTED]")
  assert.equal(redactText("got Bearer tok_1234567890 from upstream"), "got Bearer [REDACTED] from upstream")
  assert.match(redactText("x eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl"), /\[REDACTED\]/)
  assert.equal(redactText("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl"), "[REDACTED]")
})

test("redactText 擦掉 WorkBuddy / 通用 key 与 token 字段", () => {
  for (const text of [
    "key ck_test0000000000abcdefgh failed",
    "sk-abcdefghijklmnop",
    "pt_abcdefghijklmnop",
    "cpa_abcdefghijklmnop",
  ]) {
    assert.match(redactText(text), /\[REDACTED\]/)
    assert.doesNotMatch(redactText(text), /ck_test|sk-abcdef|pt_abcdef|cpa_abcdef/)
  }
  assert.equal(redactText('{"access_token":"abc123456","ok":true}'), '{"access_token":"[REDACTED]","ok":true}')
  assert.equal(redactText("refresh_token=xyz987654321"), "refresh_token=[REDACTED]")
  assert.equal(redactText("Authorization: Bearer xyz.token.value"), "Authorization: [REDACTED]")
  assert.equal(redactText("X-API-Key: ck_test0000000000abcdefgh"), "X-API-Key: [REDACTED]")
  assert.equal(redactText("X-Refresh-Token: r-123456789"), "X-Refresh-Token: [REDACTED]")
})

test("redactText 擦掉 URL 查询串里的 token / key / code", () => {
  assert.equal(
    redactText("https://example.com/cb?code=secretcode123&state=st123&ok=1"),
    "https://example.com/cb?code=[REDACTED]&state=[REDACTED]&ok=1",
  )
})

test("redactText 不误伤普通说明、状态码与模型名", () => {
  const plain = "WorkBuddy AI refused this account's sign-in (401); it refused the refresh token too; deepseek-v4.1-flash"
  assert.equal(redactText(plain), plain)
  assert.equal(redactText("credits exhausted — check package balance"), "credits exhausted — check package balance")
  assert.equal(redactText(""), "")
  assert.equal(redactText(null), "")
  assert.equal(redactText(123), "123")
})

test("redactHeaders 支持 Headers / 对象 / 数组，敏感头整值替换", () => {
  const h = new Headers({ authorization: "Bearer abcdef123456", "x-api-key": "ck_test0000000000abcdefgh", "content-type": "application/json" })
  const out = redactHeaders(h)
  assert.equal(out.authorization, "[REDACTED]")
  assert.equal(out["x-api-key"], "[REDACTED]")
  assert.equal(out["content-type"], "application/json")

  const arr = redactHeaders([["Cookie", "a=b"], ["X-Other", "Bearer abcdef123456"]])
  assert.equal(arr.Cookie, "[REDACTED]")
  assert.equal(arr["X-Other"], "Bearer [REDACTED]")

  const obj = redactHeaders({ authorization: "Bearer xyz123456", "x-refresh-token": "r1", accept: "application/json" })
  assert.equal(obj.authorization, "[REDACTED]")
  assert.equal(obj["x-refresh-token"], "[REDACTED]")
  assert.equal(obj.accept, "application/json")
})

test("redactValue 递归脱敏且不改原对象", () => {
  const input = { headers: { Authorization: "Bearer abcdef123456" }, message: "Bearer abcdef123456 failed", list: ["sk-abcdefghijklmnop"] }
  const out = redactValue(input)
  assert.equal(out.headers.Authorization, "[REDACTED]")
  assert.equal(out.message, "Bearer [REDACTED] failed")
  assert.equal(out.list[0], "[REDACTED]")
  assert.equal(input.message, "Bearer abcdef123456 failed")
})
