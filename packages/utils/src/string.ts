/**
 * 按字符（而非 UTF-16 码元）截断字符串，避免切断代理对字符。
 * 返回结果（含省略号后缀）的总长度不超过 maxLength。
 */
export function truncate(value: string, maxLength: number, suffix = '…'): string {
  if (!Number.isInteger(maxLength) || maxLength < 1) {
    throw new RangeError('maxLength 必须是不小于 1 的整数')
  }

  const characters = Array.from(value)
  if (characters.length <= maxLength) return value

  const suffixLength = Array.from(suffix).length
  return `${characters.slice(0, maxLength - suffixLength).join('')}${suffix}`
}
