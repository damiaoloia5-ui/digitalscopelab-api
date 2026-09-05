/**
 * 将毫秒时长格式化为人类可读的形式（用于日志与监控展示）。
 *
 * @example formatDuration(45) // '45ms'
 * @example formatDuration(1234) // '1.2s'
 * @example formatDuration(65000) // '1m 05s'
 * @example formatDuration(3661000) // '1h 01m'
 */
export function formatDuration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '0ms'
  if (milliseconds < 1000) return `${Math.round(milliseconds)}ms`

  const totalSeconds = milliseconds / 1000
  if (totalSeconds < 60) {
    const seconds = totalSeconds.toFixed(1).replace(/\.0$/, '')
    return `${seconds}s`
  }

  const totalMinutes = Math.floor(totalSeconds / 60)
  if (totalMinutes < 60) {
    return `${totalMinutes}m ${String(Math.floor(totalSeconds % 60)).padStart(2, '0')}s`
  }

  const hours = Math.floor(totalMinutes / 60)
  return `${hours}h ${String(totalMinutes % 60).padStart(2, '0')}m`
}
