// src/redact.mjs —— 凭据脱敏（错误消息、日志、响应摘要）
//
// 上游的错误体、登录失败原因、网关回执里偶尔会带回 Authorization / token / key。
// 这些文本会进入错误卡片、日志与测试记录；统一在出口前擦掉，而不是靠调用方记得。
// 只擦已知凭据形态，普通句子原样保留（不误伤模型名、中文说明与状态码）。

const PATTERNS = [
  // JWT：eyJ... 三段
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, "[REDACTED]"],
  // Bearer / Basic 认证头
  [/\b(Bearer|Basic)(\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1$2[REDACTED]"],
  // WorkBuddy / 通用 API key 前缀
  [/\b(?:sk|pk|ck|pt|cpa|cpk)[_-][A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  // WorkBuddy 项目自带的 Ual-Access-* 头
  [/\b(Ual-Access-[A-Za-z-]+)(\s*[:=]\s*)[^\s,;}"']+/gi, "$1$2[REDACTED]"],
  // "access_token": "..." / refreshToken=... / api_key: ... 等字段
  [
    /("?(?:access[_-]?token|refresh[_-]?token|accessToken|refreshToken|api[_-]?key|apikey|password|secret)"?\s*[:=]\s*"?)[^"\s,;}]+/gi,
    "$1[REDACTED]",
  ],
  // Authorization / X-API-Key / X-Refresh-Token / Cookie 头的文本形式
  [/\b((?:X-API-Key|X-Refresh-Token|Authorization|Cookie|Set-Cookie)\s*:\s*)[^\r\n]+/gi, "$1[REDACTED]"],
  // 查询串里的 token= / key= / code=
  [/([?&](?:token|access_token|refresh_token|api_key|key|code|state)=)[^&\s#]+/gi, "$1[REDACTED]"],
]

export function redactText(value) {
  let text = typeof value === "string" ? value : String(value ?? "")
  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement)
  return text
}

function headerEntries(headers) {
  if (!headers || typeof headers !== "object") return []
  if (typeof headers.forEach === "function" && !Array.isArray(headers)) {
    const list = []
    headers.forEach((value, key) => list.push([key, value]))
    return list
  }
  if (Array.isArray(headers)) return headers
  return Object.entries(headers)
}

export function redactHeaders(headers = {}) {
  const out = {}
  for (const [key, value] of headerEntries(headers)) {
    const name = String(key)
    out[name] = /authorization|x-api-key|refresh-token|cookie|token|secret|password|signature/i.test(name)
      ? "[REDACTED]"
      : redactText(value)
  }
  return out
}

/** 深拷贝并擦掉对象里的凭据字段（响应摘要 / 诊断输出用）。只处理普通对象与数组。 */
export function redactValue(value, depth = 0) {
  if (depth > 6) return "[TRUNCATED]"
  if (typeof value === "string") return redactText(value)
  if (!value || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1))
  const out = {}
  for (const [key, raw] of Object.entries(value)) {
    if (/authorization|x-api-key|refresh-token|cookie|token|secret|password|signature/i.test(key)) {
      out[key] = "[REDACTED]"
    } else {
      out[key] = redactValue(raw, depth + 1)
    }
  }
  return out
}
