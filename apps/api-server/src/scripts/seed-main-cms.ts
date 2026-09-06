/**
 * Main CMS 初始导入：读取 main 仓导出的内容 JSON（scripts/export-content.mjs
 * 的产物），经服务层不变式校验后 upsert 进 dsl_main，并可选立即发布快照。
 *
 * 用法：pnpm --filter @digitalscopelab/api-server exec tsx src/scripts/seed-main-cms.ts \
 *        <path-to-main-content-seed.json> [--publish]
 */
import { readFile } from 'node:fs/promises'

import {
  publishMain,
  upsertService,
  upsertTool,
  upsertToolGroup,
  upsertUpdate,
} from '../modules/main-cms/main.service'
import { disconnectMainPrisma } from '../modules/main-cms/main.client'

interface LocalizedText {
  zhCN: string
  enUS: string
}

interface SeedFile {
  services: Array<{
    id: string
    name: string
    shortName: string | null
    tagline: LocalizedText
    description: LocalizedText
    url: string | null
    category: string
    status: string
    version: string | null
    tags: string[] | null
    icon: string | null
    links: { docs?: string; repo?: string; changelog?: string } | null
    featured: boolean
    highlights: LocalizedText[] | null
    since: string | null
    visibility: 'PUBLIC' | 'HIDDEN' | 'INTERNAL'
    order: number
  }>
  toolGroups: Array<{
    id: string
    label: LocalizedText
    description: LocalizedText
    order: number
  }>
  tools: Array<{
    id: string
    groupId: string
    name: string
    status: string
    tagline: LocalizedText
    visibility: 'PUBLIC' | 'HIDDEN' | 'INTERNAL'
  }>
  updates: Array<{
    id: string
    date: string
    type: string
    title: LocalizedText
    summary: LocalizedText
    serviceId: string | null
    version: string | null
    url: string | null
  }>
}

const SEED_ACTOR = 'system-seed'

async function main(): Promise<void> {
  const [, , seedPath, publishFlag] = process.argv
  if (seedPath === undefined) {
    console.error('用法: tsx src/scripts/seed-main-cms.ts <seed.json> [--publish]')
    process.exit(1)
  }

  const seed = JSON.parse(await readFile(seedPath, 'utf8')) as SeedFile
  console.log(
    `==> 导入 services=${seed.services.length} groups=${seed.toolGroups.length} tools=${seed.tools.length} updates=${seed.updates.length}`,
  )

  for (const [index, service] of seed.services.entries()) {
    await upsertService(SEED_ACTOR, {
      ...service,
      category: service.category as 'product',
      status: service.status as 'online',
      visibility: service.visibility,
      order: index + 1,
    })
  }
  for (const [index, group] of seed.toolGroups.entries()) {
    await upsertToolGroup(SEED_ACTOR, { ...group, order: index + 1 })
  }
  for (const [index, tool] of seed.tools.entries()) {
    await upsertTool(SEED_ACTOR, {
      id: tool.id,
      groupId: tool.groupId,
      name: tool.name,
      status: tool.status as 'development',
      tagline: tool.tagline,
      visibility: tool.visibility,
      order: index + 1,
    })
  }
  for (const update of seed.updates) {
    await upsertUpdate(SEED_ACTOR, {
      ...update,
      type: update.type as 'release',
    })
  }
  console.log('✓ 导入完成（全部经不变式校验）')

  if (publishFlag === '--publish') {
    const result = await publishMain(SEED_ACTOR)
    console.log(`✓ 已发布快照（record=${result.recordId} webhook=${result.webhook}）`)
  }
}

try {
  await main()
} finally {
  await disconnectMainPrisma()
}
