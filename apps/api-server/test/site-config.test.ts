import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { resetSiteConfigCache } from '../src/routes/site-config.routes'

/**
 * 公开站点配置端点（站点公告横幅数据源）：
 * 任何前端可匿名读取，但只暴露白名单双键，绝不泄露未来新增的私有配置。
 */
const app = createApp()

beforeAll(async () => {
  await prisma.siteConfig.upsert({
    where: { key: 'siteNotice' },
    create: { key: 'siteNotice', value: '今晚 22:00 例行维护' },
    update: { value: '今晚 22:00 例行维护' },
  })
  resetSiteConfigCache()
})

describe('GET /api/v1/site-config（公开站点配置）', () => {
  it('匿名可读，返回白名单双键', async () => {
    const response = await request(app).get('/api/v1/site-config')

    expect(response.status).toBe(200)
    expect(response.body.success).toBe(true)
    expect(response.body.data).toEqual({
      siteNotice: '今晚 22:00 例行维护',
      maintenanceMode: false,
    })
  })

  it('数据体不包含白名单之外的键', async () => {
    const response = await request(app).get('/api/v1/site-config')

    expect(Object.keys(response.body.data).sort()).toEqual(['maintenanceMode', 'siteNotice'])
  })

  it('30s 缓存内不重复查询数据库', async () => {
    resetSiteConfigCache()
    const first = await request(app).get('/api/v1/site-config')
    // 更新库值但不失效缓存——第二个请求应仍读到旧文案
    await prisma.siteConfig.update({
      where: { key: 'siteNotice' },
      data: { value: '已更新的公告' },
    })
    const second = await request(app).get('/api/v1/site-config')

    expect(first.status).toBe(200)
    expect(second.body.data.siteNotice).toBe('今晚 22:00 例行维护')

    // 还原 + 失效缓存，避免污染其他用例
    await prisma.siteConfig.update({
      where: { key: 'siteNotice' },
      data: { value: '今晚 22:00 例行维护' },
    })
    resetSiteConfigCache()
  })
})
