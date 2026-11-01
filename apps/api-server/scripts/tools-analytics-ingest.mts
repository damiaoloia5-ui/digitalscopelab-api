/** Local/server CLI share the same validated manifest, transaction and provenance logic. */
import { readFileSync } from 'node:fs'
import { disconnectMainPrisma } from '../src/modules/main-cms/main.client'
import { ingestAccessLog } from '../src/modules/tools-analytics/tools-analytics.service'
import { validateManifest } from '../src/modules/tools-analytics/manifest.service'

const [logPath, manifestPath, ...extra] = process.argv.slice(2)
if (!logPath || extra.length) {
  console.error(
    '用法: tsx scripts/tools-analytics-ingest.mts <完整日期 access.log> [对应 tools-manifest.json]',
  )
  process.exit(2)
}
try {
  const manifest = manifestPath
    ? validateManifest(JSON.parse(readFileSync(manifestPath, 'utf8')))
    : undefined
  if (manifest === null) throw new Error('manifest 无效')
  const result = await ingestAccessLog(readFileSync(logPath, 'utf8'), manifest)
  console.log(JSON.stringify(result, null, 2))
} finally {
  await disconnectMainPrisma()
}
