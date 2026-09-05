/**
 * 解析以逗号分隔的环境变量列表（如 CORS_ORIGINS）。
 * 自动去除首尾空白并忽略空项。
 */
export function parseEnvList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}
