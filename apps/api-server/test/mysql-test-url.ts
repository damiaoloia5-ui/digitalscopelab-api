/**
 * MySQL 测试库连接构造（本机开发容器 dsl-mysql-dev:3316）。
 * 主机/账号/口令均可经环境变量覆盖（DSL_TEST_MYSQL_*），默认值仅为
 * 本机开发容器约定（见根目录 DATABASE_BACKUP_RESTORE_RUNBOOK.md，
 * 生产环境禁用该默认账号）。
 */
export function resolveMysqlTestUrl(database: string): string {
  const host = process.env.DSL_TEST_MYSQL_HOST ?? '127.0.0.1:3316'
  const user = process.env.DSL_TEST_MYSQL_USER ?? 'dsl'
  const pass = process.env.DSL_TEST_MYSQL_PASS ?? 'dsl_dev_pass'
  return `mysql://${user}:${pass}@${host}/${database}`
}
