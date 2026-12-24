#!/usr/bin/env node
// Read-only local health check. Never sends network requests and never prints credentials.
// Checks the dual-region plugin wiring, static catalog, option defaults, new safety modules,
// documentation markers and the local plugin-auth store (counts only, never values).
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

function expect(checks, condition, label, reason) {
  checks.push({ label, ok: Boolean(condition), reason: condition ? "" : reason })
}

export function versionAtLeast(actual, minimum) {
  const parse = (value) => String(value).split(".").map((part) => Number.parseInt(part, 10) || 0)
  const left = parse(actual)
  const right = parse(minimum)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a > b
  }
  return true
}

function storeFilesOf(home, env) {
  const files = [
    join(env.XDG_CONFIG_HOME || join(home, ".config"), "magpie", "plugin-auth.json"),
    join(home, ".config", "magpie", "plugin-auth.json"),
  ]
  if (env.APPDATA) files.push(join(env.APPDATA, "magpie", "plugin-auth.json"))
  return [...new Set(files)]
}

export async function runDoctor({
  root = process.cwd(),
  home = homedir(),
  env = process.env,
  nodeVersion = process.versions.node,
  now = Date.now,
} = {}) {
  const checks = []
  const failures = []
  const add = (condition, label, reason) => {
    expect(checks, condition, label, reason)
    if (!condition) failures.push(`${label} | ${reason}`)
  }

  add(versionAtLeast(nodeVersion, "22.19.0"), "Node 版本满足 >=22.19.0", `当前 ${nodeVersion}`)

  const pkgPath = join(root, "package.json")
  add(existsSync(pkgPath), "package.json 存在", pkgPath)
  let pkg = {}
  if (existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
      add(true, "package.json 可解析", "")
    } catch (error) {
      add(false, "package.json 可解析", String(error?.message ?? error))
    }
  }
  const magpie = pkg.magpie ?? {}
  add(pkg.type === "module", "type 是 module", "magpie 用 import() 加载")
  add(/^\d+\.\d+\.\d+/.test(pkg.version ?? ""), "version 是语义化版本", String(pkg.version ?? ""))
  add(Number.isInteger(magpie.maxConcurrency) && magpie.maxConcurrency >= 1, "magpie.maxConcurrency 是正整数", String(magpie.maxConcurrency))
  add(/^data:image\//.test(String(magpie.icon ?? "")), "magpie.icon 是内嵌图", "缺少 data:image/ 图标")
  const scripts = pkg.scripts ?? {}
  for (const name of ["test", "check", "doctor", "probe"]) {
    add(typeof scripts[name] === "string" && scripts[name].length > 0, `package.json scripts.${name} 存在`, "缺 npm 入口")
  }

  const requiredFiles = [
    "index.mjs",
    "README.md",
    "CHANGELOG.md",
    "NOTICE.md",
    "ERROR-CODES.md",
    "docs/ARCHITECTURE.md",
    "scripts/check.mjs",
    "scripts/doctor.mjs",
    "scripts/probe-live.mjs",
    "src/redact.mjs",
    "src/errors.mjs",
    "src/request-gate.mjs",
    "src/catalog-cache.mjs",
    "src/echo-model.mjs",
    "src/sse-stream.mjs",
    "src/model-context.mjs",
    "src/workbuddy/runtime.mjs",
    "tests/redact.test.mjs",
    "tests/errors.test.mjs",
    "tests/echo-sse.test.mjs",
    "tests/security-defaults.test.mjs",
  ]
  for (const rel of requiredFiles) add(existsSync(join(root, rel)), `文件存在：${rel}`, "缺少工程文件")

  const entryPath = join(root, "index.mjs")
  if (existsSync(entryPath)) {
    try {
      const loaded = await import(pathToFileURL(entryPath).href)
      const factories = Object.entries(loaded).filter(([name, value]) => typeof value === "function" && /Plugin$/.test(name))
      add(factories.length === 2, "入口恰好导出两个 *Plugin", `实际 ${factories.length}`)
      for (const [name, factory] of factories) {
        const hooks = await factory({ client: {} })
        add(Boolean(hooks?.config && hooks?.auth && hooks?.provider), `${name} 钩子齐全`, "缺 config/auth/provider")
        add(typeof hooks?.auth?.refresh === "function" && typeof hooks?.auth?.loader === "function", `${name} 认证契约齐全`, "缺 refresh/loader")
        add(Number.isInteger(hooks?.auth?.maxConcurrency) && hooks.auth.maxConcurrency >= 1, `${name} maxConcurrency 合法`, String(hooks?.auth?.maxConcurrency))
        const cfg = { provider: {} }
        await hooks.config(cfg)
        const provider = cfg.provider?.[hooks.provider.id]
        add(Boolean(provider && provider.models && Object.keys(provider.models).length > 0), `${name} 静态模型非空`, "config() 没写出模型")
        const optionKeys = (hooks.auth.options ?? []).map((o) => o.key)
        if (hooks.auth.provider === "workbuddy") {
          add(optionKeys.includes("growth_center"), "国服声明 growth_center 选项", optionKeys.join(","))
          add(optionKeys.includes("auto_compensation"), "国服声明 auto_compensation 选项", optionKeys.join(","))
          const growth = (hooks.auth.options ?? []).find((o) => o.key === "growth_center")
          add(growth?.default === false, "growth_center 默认关闭", "风险自动任务必须默认关")
          add(
            provider?.models?.["deepseek-v4.1-flash-1214"]?.apiId === "deepseek-v4.1-flash" &&
              provider?.models?.["deepseek-v4.1-flash-1214"]?.name === "DeepSeek V4.1 Flash 1214",
            "国服静态表公开 1214 id（apiId 留上游 raw id）",
            "缺 deepseek-v4.1-flash-1214 / apiId",
          )
          add(typeof hooks.auth.checkin === "function", "国服有 checkin", "缺 checkin 钩子")
        } else {
          add(!optionKeys.includes("growth_center"), "国际服不声明 growth_center", "国际版无成长中心")
          add(!optionKeys.includes("auto_compensation"), "国际服不声明 auto_compensation", "国际版无补偿活动")
          add(hooks.auth.checkin === undefined, "国际服无 checkin", "国际版无签到")
        }
        add(
          !(hooks.auth.options ?? []).some((o) => /invite|captcha/i.test(String(o.key))),
          `${name} 无邀请/验证码选项`,
          "不应自动代解验证码或邀请",
        )
      }
      const sites = loaded._internal?.SITES ?? {}
      const aiMap = sites["workbuddy-ai"]?.modelIds?.["deepseek-v4.1-flash-sg"]
      add(
        aiMap?.id === "deepseek-v4.1-flash-1214-sg" &&
          aiMap?.apiId === "deepseek-v4.1-flash-sg" &&
          aiMap?.name === "DeepSeek V4.1 Flash 1214 (SG)",
        "workbuddy-ai 公开模型 id 映射正确",
        "deepseek-v4.1-flash-sg → deepseek-v4.1-flash-1214-sg",
      )
      const aiFree = sites["workbuddy-ai"]?.modelIds?.["deepseek-v4.1-flash"]
      add(
        aiFree?.id === "deepseek-v4.1-flash-1214" &&
          aiFree?.apiId === "deepseek-v4.1-flash" &&
          aiFree?.name === "DeepSeek V4.1 Flash 1214",
        "workbuddy-ai 免费 deepseek 公开 1214 id",
        "deepseek-v4.1-flash → deepseek-v4.1-flash-1214",
      )
      const cnMap = sites.workbuddy?.modelIds?.["deepseek-v4.1-flash"]
      add(
        cnMap?.id === "deepseek-v4.1-flash-1214" &&
          cnMap?.apiId === "deepseek-v4.1-flash" &&
          cnMap?.name === "DeepSeek V4.1 Flash 1214",
        "国服 deepseek 公开 1214 id",
        "workbuddy deepseek-v4.1-flash → deepseek-v4.1-flash-1214",
      )
      try {
        const runtime = await import(pathToFileURL(join(root, "src", "workbuddy", "runtime.mjs")).href)
        const internal = runtime._internal ?? {}
        add(internal.OFF_TAKEN?.has("deepseek-v4.1-flash-1214-sg") === true, "OFF_TAKEN 含新公开 id", "缺 deepseek-v4.1-flash-1214-sg")
        add(internal.OFF_TAKEN?.has("deepseek-v4.1-flash-1214") === true, "OFF_TAKEN 含 1214 公开 id", "缺 deepseek-v4.1-flash-1214")
        add(internal.OFF_TAKEN?.has("deepseek-v4.1-flash-sg") === true, "OFF_TAKEN 保留旧 id 别名", "缺 deepseek-v4.1-flash-sg")
        add(
          ["hy4.1-flash", "hy4.1-flash-paid", "hy4std", "hy4flash", "hy4flash-free"].every((id) => internal.OFF_TAKEN?.has(id) === true),
          "OFF_TAKEN 含 hy4 家族（2026-12-24 实测 none 关思考）",
          "OFF_TAKEN 缺 hy4 家族",
        )
        add(
          ["kimi-k2.8-preview", "kimi-k3-1", "glm-5.3"].every((id) => !internal.OFF_TAKEN?.has(id)),
          "OFF_TAKEN 不含 none 仍思考的模型",
          "OFF_TAKEN 误含 kimi / glm",
        )
        add(loaded._internal?.SITES?.["workbuddy-ai"]?.noImages === undefined, "workbuddy-ai 不再有 noImages 黑名单", "noImages 仍存在")
        add(
          internal.FREE_WINDOW_AI?.aliases?.includes("deepseek-v4.1-flash-1214") === true,
          "AI 限量表含 1214 公开 id",
          "FREE_WINDOW_AI 缺 deepseek-v4.1-flash-1214",
        )
        add(
          internal.FREE_WINDOW_AI?.aliases?.includes("deepseek-v4.1-flash-1214-sg") === true,
          "AI 限量表含新公开 id",
          "FREE_WINDOW_AI 缺 deepseek-v4.1-flash-1214-sg",
        )
        add(
          internal.CN_ESTIMATED_WINDOWS?.[0]?.aliases?.includes("deepseek-v4.1-flash-1214") === true,
          "国服限量表含 1214 公开 id",
          "CN_ESTIMATED_WINDOWS 缺 deepseek-v4.1-flash-1214",
        )
        const sites = loaded._internal?.SITES ?? {}
        const alnum = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")
        const catalog = [sites.workbuddy, sites["workbuddy-ai"]].filter(Boolean).flatMap((site) => Object.values(internal.configModels?.(site) ?? {}))
        add(
          catalog.length > 0 &&
            catalog.every((m) => m.limit?.context === 1000000 || (m.limit?.context > 0 && m.limit.context < 1000000 && m.tag === `${Math.round(m.limit.context / 1000)}K`)),
          "上下文规范化：>=1M 写 1,000,000，<1M 写 K tag",
          "configModels 上下文/tag 规则异常",
        )
        const missingCtx = internal.configModels?.({ ...sites.workbuddy, models: [["no-context", "No-Context"]] })
        add(
          missingCtx?.["no-context"]?.limit === undefined && missingCtx?.["no-context"]?.tag === undefined,
          "不确定上下文时省略 limit / tag",
          "缺少上下文却写了 limit 或 tag",
        )
        add(
          catalog.every((m) => m.tag === undefined || m.tag.length <= 16),
          "模型 tag 不超过 16 字",
          "存在超过 16 字的模型 tag",
        )
        add(
          catalog.every((m) => alnum(m.name).includes(alnum(m.id))),
          "静态显示名包含公开 id 字母数字",
          "静态显示名缺公开 id 字母数字",
        )
        add(
          internal.isModelAvailable?.({ id: "x", disabled: true }) === false && internal.isModelAvailable?.({ id: "x" }) === true,
          "账号可用性过滤规则可用",
          "isModelAvailable 异常",
        )
      } catch (error) {
        add(false, "runtime 模块可加载（模型映射检查）", String(error?.message ?? error))
      }
    } catch (error) {
      add(false, "入口可 import", String(error?.message ?? error))
    }
  }

  const redactPath = join(root, "src", "redact.mjs")
  if (existsSync(redactPath)) {
    try {
      const redact = await import(pathToFileURL(redactPath).href)
      add(redact.redactText("Bearer abcdef123456") === "Bearer [REDACTED]", "redactText 可用", "脱敏规则异常")
    } catch (error) {
      add(false, "redactText 可加载", String(error?.message ?? error))
    }
  }

  const errorsPath = join(root, "src", "errors.mjs")
  if (existsSync(errorsPath)) {
    try {
      const errors = await import(pathToFileURL(errorsPath).href)
      add(errors.parseRetryAfter("2") === 2000, "parseRetryAfter 可用", "Retry-After 解析异常")
      add(errors.classifyUpstream({ status: 403, text: '{"code":11140}' }).kind === "risk_control", "403 风控分类可用", "分类异常")
      add(Boolean(errors.HINTS.quota && errors.HINTS.rate_limited), "中文 hint 齐全", "缺 hint")
    } catch (error) {
      add(false, "errors 模块可加载", String(error?.message ?? error))
    }
  }

  const echoPath = join(root, "src", "echo-model.mjs")
  if (existsSync(echoPath)) {
    try {
      const echo = await import(pathToFileURL(echoPath).href)
      const result = echo.rewritePayload(
        { model: "Deepseek-V4.1-Flash", choices: [{ delta: { reasoning_content: "r" } }] },
        "deepseek-v4.1-flash",
        { site: { id: "workbuddy", models: [] }, labels: echo.knownEchoLabelsOf({ models: [] }) },
      )
      add(result === true, "回声/思考双写规则可用", "rewritePayload 未命中")
      const raw = { model: "some-upstream-raw-id", choices: [{ message: { content: "ok" } }] }
      add(
        echo.rewritePayload(raw, "glm-5.3", { site: { id: "workbuddy", models: [] } }) === true && raw.model === "glm-5.3",
        "成功响应 model 统一写回请求的公开 id",
        "未知 / raw id 回声未写回",
      )
    } catch (error) {
      add(false, "echo-model 可加载", String(error?.message ?? error))
    }
  }

  const readmePath = join(root, "README.md")
  if (existsSync(readmePath)) {
    const readme = readFileSync(readmePath, "utf8")
    add(
      readme.includes("1214") &&
        readme.includes("deepseek-v4.1-flash-1214") &&
        readme.includes("deepseek-v4.1-flash-sg") &&
        readme.includes("deepseek-v4.1-flash-1214-sg"),
      "README 记录 12-17 指纹与公开模型 id",
      "缺指纹/公开 id 说明",
    )
  }

  const storeFile = storeFilesOf(home, env).find((file) => existsSync(file))
  if (!storeFile) {
    add(true, "账号库只读检查（未找到文件，跳过）", "")
  } else {
    try {
      const store = JSON.parse(readFileSync(storeFile, "utf8"))
      const ids = ["workbuddy", "workbuddy-ai"]
      const keys = Object.keys(store).filter((key) => ids.some((id) => key === id || key.startsWith(`${id}#`)))
      let expired = 0
      let soon = 0
      let noExpiry = 0
      const at = now()
      for (const key of keys) {
        const value = store[key]
        const expires = Number(value?.expires)
        if (!Number.isFinite(expires) || expires <= 0) noExpiry += 1
        else if (expires <= at) expired += 1
        else if (expires <= at + 7 * 24 * 60 * 60 * 1000) soon += 1
      }
      add(keys.length > 0, `账号库只读检查：${keys.length} 个账号（过期 ${expired}，7 天内到期 ${soon}，未设到期 ${noExpiry}）`, "账号库没有 workbuddy / workbuddy-ai 账号")
    } catch {
      add(false, "账号库只读检查", "读取失败（内容未输出）")
    }
  }

  return { checks, failures }
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isDirectRun) {
  let root = process.cwd()
  let home = homedir()
  const args = process.argv.slice(2)
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--root" && args[index + 1]) root = args[index + 1]
    if (args[index] === "--home" && args[index + 1]) home = args[index + 1]
  }
  const { checks, failures } = await runDoctor({ root, home })
  for (const check of checks) {
    console.log(`${check.ok ? "✓" : "✗"} ${check.label}${check.ok ? "" : ` | ${check.reason}`}`)
  }
  console.log(`\n通过 ${checks.filter((item) => item.ok).length} · 失败 ${failures.length}`)
  if (failures.length > 0) process.exit(1)
}
