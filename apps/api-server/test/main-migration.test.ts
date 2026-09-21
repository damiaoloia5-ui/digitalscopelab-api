import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Phase 6.8 → Staging RC02：prisma-main 迁移护栏。
 * 历史 GAP：schema 存在而迁移目录缺失（依赖 db push，违反 deploy 纪律）。
 * 本测试锁定：迁移目录/锁文件/SQL 非空/schema 一致性信号（内容级 diff 由
 * prisma migrate diff --exit-code 在部署预检承担，此处做结构级守卫）。
 */

const schemaDir = join(__dirname, '../prisma-main')
const migrationsDir = join(schemaDir, 'migrations')

describe('prisma-main 迁移护栏（RC02 GAP 修复）', () => {
  it('migrations 目录存在且含 migration_lock.toml（provider=mysql）', () => {
    expect(existsSync(migrationsDir)).toBe(true)
    const lock = readFileSync(join(migrationsDir, 'migration_lock.toml'), 'utf-8')
    expect(lock).toContain('provider = "mysql"')
  })

  it('初始迁移存在且 SQL 非空（≥6 表 = schema 全部 model）', () => {
    const dirs = readdirSync(migrationsDir).filter((name) => !name.endsWith('.toml'))
    expect(dirs.length).toBeGreaterThanOrEqual(1)
    const init = dirs.sort()[0]!
    const sql = readFileSync(join(migrationsDir, init, 'migration.sql'), 'utf-8')
    expect(sql.length).toBeGreaterThan(500)
    // schema 的 6 个 model 全部落表
    for (const table of [
      'MainService',
      'MainToolGroup',
      'MainTool',
      'MainUpdate',
      'MainPublishedSnapshot',
      'MainPublishRecord',
    ]) {
      expect(sql).toContain(`CREATE TABLE \`${table}\``)
    }
  })

  it('SQL 与 schema 关键结构对齐（FK/索引/字符集/精度）', () => {
    const dirs = readdirSync(migrationsDir).filter((name) => !name.endsWith('.toml'))
    const sql = readFileSync(join(migrationsDir, dirs.sort()[0]!, 'migration.sql'), 'utf-8')
    // MainTool.groupId FK（RESTRICT/CASCADE = Prisma 默认）
    expect(sql).toContain('FOREIGN KEY (`groupId`) REFERENCES `MainToolGroup`(`id`)')
    expect(sql).toContain('ON DELETE RESTRICT ON UPDATE CASCADE')
    // @@index 声明
    expect(sql).toContain('INDEX `MainTool_groupId_idx`')
    expect(sql).toContain('INDEX `MainUpdate_date_idx`')
    // Prisma MySQL 基线字符集
    expect(sql).toContain('utf8mb4_unicode_ci')
    // @updatedAt/@default(now()) → DATETIME(3) 精度
    expect(sql).toContain('DATETIME(3)')
    // @db.LongText（PublishedSnapshot.data）
    expect(sql).toContain('LONGTEXT')
    // 默认值：visibility='PUBLIC' / featured=false / order=0 / snapshot id='published'
    expect(sql).toContain("DEFAULT 'PUBLIC'")
    expect(sql).toContain('DEFAULT false')
    expect(sql).toContain("DEFAULT 'published'")
  })
})
