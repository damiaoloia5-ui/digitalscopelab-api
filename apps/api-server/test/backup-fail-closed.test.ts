import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, readdirSync, rmSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterAll, describe, expect, it } from 'vitest'

/**
 * Phase 6.7 审计修复（F3）：备份脚本 fail-closed 契约。
 * 生产环境（NODE_ENV/APP_ENV=production）未配置 DSL_KEYS_DIR 时：
 * 必须非零退出、不产生任何备份产物；开发/测试环境不受影响（守卫不触发）。
 */
const execFileAsync = promisify(execFile)

const workDir = path.join(tmpdir(), `dsl-backup-failclosed-${Date.now()}`)
const scriptPath = path.resolve('scripts/backup-db.mjs')

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true })
})

function runScript(env: Record<string, string>) {
  return execFileAsync(process.execPath, [scriptPath, dbFile(), backupDir()], {
    env: { ...process.env, ...env },
    timeout: 30_000,
  })
}

function dbFile(): string {
  return path.join(workDir, 'dummy.db')
}

function backupDir(): string {
  return path.join(workDir, 'backups')
}

describe('backup-db.mjs fail-closed（生产无密钥环 → 拒绝明文备份）', () => {
  it('encrypts a real isolated SQLite backup and restores rows; encryption failure leaves no plaintext', async () => {
    mkdirSync(workDir, { recursive: true })
    const database = path.join(workDir, 'roundtrip.db')
    await execFileAsync(process.execPath, [
      '--input-type=module',
      '-e',
      "import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(process.argv[1]); db.exec(\"CREATE TABLE fixture(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO fixture VALUES(1, '备份恢复验证');\"); db.close()",
      database,
    ])
    const failedDir = path.join(workDir, 'failed')
    await expect(
      execFileAsync(process.execPath, [scriptPath, database, failedDir], {
        env: {
          ...process.env,
          APP_ENV: 'production',
          DSL_KEYS_DIR: path.join(workDir, 'missing-keys'),
        },
      }),
    ).rejects.toThrow()
    expect(readdirSync(failedDir)).toEqual([])
    const keys = path.join(workDir, 'keys')
    await execFileAsync(process.execPath, [
      path.resolve('apps/api-server/scripts/generate-envelope-keys.mjs'),
      '--dir',
      keys,
    ])
    const encryptedDir = path.join(workDir, 'encrypted')
    await execFileAsync(process.execPath, [scriptPath, database, encryptedDir], {
      env: { ...process.env, APP_ENV: 'production', DSL_KEYS_DIR: keys },
    })
    const files = readdirSync(encryptedDir)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/\.sqlite\.gz\.dslenc$/)
    const encrypted = path.join(encryptedDir, files[0]!)
    expect(readFileSync(encrypted, 'utf8')).not.toContain('备份恢复验证')
    await execFileAsync(process.execPath, [
      path.resolve('apps/api-server/node_modules/tsx/dist/cli.mjs'),
      path.resolve('apps/api-server/src/scripts/backup-crypto.ts'),
      'open',
      '--keys',
      keys,
      '--file',
      encrypted,
    ])
    const restored = encrypted.replace(/\.gz\.dslenc$/, '')
    const result = await execFileAsync(process.execPath, [
      '--input-type=module',
      '-e',
      "import{DatabaseSync}from'node:sqlite';const db=new DatabaseSync(process.argv[1]);console.log(JSON.stringify({integrity:db.prepare('PRAGMA integrity_check').all(),rows:db.prepare('SELECT * FROM fixture').all()}));db.close()",
      restored,
    ])
    expect(JSON.parse(result.stdout)).toEqual({
      integrity: [{ integrity_check: 'ok' }],
      rows: [{ id: 1, value: '备份恢复验证' }],
    })
    expect(createHash('sha256').update(readFileSync(restored)).digest('hex')).toMatch(
      /^[a-f0-9]{64}$/,
    )
  }, 30_000)
  it('NODE_ENV=production 且无 DSL_KEYS_DIR：非零退出、无产物、输出拒绝原因', async () => {
    mkdirSync(workDir, { recursive: true })
    writeFileSync(dbFile(), 'dummy')

    const result = await runScript({ NODE_ENV: 'production', DSL_KEYS_DIR: '' }).then(
      (r) => ({ ok: true, ...r }),
      (err) => ({ ok: false, code: err.code, stderr: String(err.stderr) }),
    )

    expect(result.ok).toBe(false)
    expect((result as { code?: number }).code).not.toBe(0)
    expect(String((result as { stderr?: string }).stderr)).toContain('拒绝执行')
    expect(existsSync(backupDir())).toBe(false)
  })

  it('APP_ENV=production 同样触发（任一生产标记即拒绝）', async () => {
    mkdirSync(workDir, { recursive: true })
    writeFileSync(dbFile(), 'dummy')

    const result = await runScript({ APP_ENV: 'production', DSL_KEYS_DIR: '' }).then(
      (r) => ({ ok: true, ...r }),
      (err) => ({ ok: false, code: err.code, stderr: String(err.stderr) }),
    )
    expect(result.ok).toBe(false)
    expect(String((result as { stderr?: string }).stderr)).toContain('拒绝执行')
  })

  it('开发环境（无生产标记）：守卫不触发——错误（若有）不来自 fail-closed 分支', async () => {
    mkdirSync(workDir, { recursive: true })
    writeFileSync(dbFile(), 'dummy')

    const result = await runScript({ NODE_ENV: '', APP_ENV: '', DSL_KEYS_DIR: '' }).then(
      (r) => ({ ok: true, stderr: String(r.stderr) }),
      (err) => ({ ok: false, stderr: String(err.stderr) }),
    )
    // dummy 文件非有效 SQLite——脚本可能因 VACUUM 失败，但不允许出现 fail-closed 文案
    expect(result.stderr).not.toContain('拒绝执行')
    // 且不残留明文备份产物（失败路径同样不落盘）
    if (existsSync(backupDir())) {
      expect(readdirSync(backupDir()).length).toBe(0)
    }
  })
})
