/**
 * 日志脱敏：递归遍历对象，将命中敏感关键字的字段值替换为占位符。
 *
 * 用于服务端日志输出前的统一清洗，防止密码、令牌、Cookie、
 * 手机号等敏感信息进入日志。非对象原样返回。
 */

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|token|authorization|cookie|session|credential|api[-_]?key|access[-_]?key|private[-_]?key|phone|mobile)/i

const MASK = '[REDACTED]'
const DEFAULT_MAX_DEPTH = 6

export function redactSensitive(value: unknown, options?: { maxDepth?: number }): unknown {
  return redact(value, new WeakSet<object>(), 0, options?.maxDepth ?? DEFAULT_MAX_DEPTH)
}

function redact(value: unknown, seen: WeakSet<object>, depth: number, maxDepth: number): unknown {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Error) return value
  if (seen.has(value)) return '[Circular]'
  if (depth >= maxDepth) return '[MaxDepth]'

  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redact(item, seen, depth + 1, maxDepth))
    }

    const output: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SENSITIVE_KEY_PATTERN.test(key)
        ? MASK
        : redact(child, seen, depth + 1, maxDepth)
    }
    return output
  } finally {
    seen.delete(value)
  }
}
