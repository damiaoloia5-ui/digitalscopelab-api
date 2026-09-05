import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const targetPath = path.join(rootDir, 'packages', 'config', 'src', 'version.ts')

const rootPackage = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
const version = rootPackage.version

if (typeof version !== 'string' || version.length === 0) {
  console.error('sync-version: 无法从根目录 package.json 读取有效的 version 字段')
  process.exit(1)
}

const content = `// 本文件由 scripts/sync-version.mjs 自动生成，请勿手工修改。
// 版本号唯一来源：仓库根目录 package.json 的 version 字段。
export const APP_VERSION = '${version}'
`

const current = readFileSync(targetPath, 'utf8')
if (current === content) {
  console.log(`sync-version: 版本已同步 (${version})`)
} else {
  writeFileSync(targetPath, content, 'utf8')
  console.log(`sync-version: 已写入版本 ${version} -> packages/config/src/version.ts`)
}
