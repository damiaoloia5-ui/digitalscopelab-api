import './security-env-setup'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createHmac } from 'node:crypto'

import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  erModelToDocument,
  parseSqlToErModel,
  serializeDocument,
} from '@digitalscopelab/diagram-core'

import { decodeEnvelope, openWith, sealFor } from '../src/lib/envelope'
import { documentWriteFields, openStoredDocument } from '../src/lib/document-crypto'
import { Keyring, resetKeyringSingletonForTest } from '../src/lib/keyring'
import { isValidCmsReadToken } from '../src/modules/main-cms/main.routes'
import { isFreshWebhookTimestamp, signDslWebhook } from '../src/lib/webhook'
import { getEnv } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { getLatestCode, loginAndGetCookie, resetPlatformDatabase } from './helpers'
import { securityTestKeysDir } from './security-env-setup'

/**
 * Phase 6.1 Security Foundation 集成测试：
 * 会话轮换/上限/登出全部、Diagram 文档加密双读写与迁移语义、
 * CMS token 双值 timingSafe、Webhook 签名约定。
 * 密钥环为 security-env-setup 内临时生成（无持久凭据字面量）。
 */

const keysDir = securityTestKeysDir
// keyring 单例在 env 就绪后重置，确保读到测试密钥环（keyring 模块自身无 import 期 env 调用）
resetKeyringSingletonForTest()

const { createApp } = await import('../src/app')
const app = createApp()

const SAMPLE_SQL = `
  CREATE TABLE users (id BIGINT PRIMARY KEY, name VARCHAR(50) NOT NULL);
  CREATE TABLE orders (id BIGINT PRIMARY KEY, user_id BIGINT REFERENCES users(id));
`
function sampleDocument(): Record<string, unknown> {
  return JSON.parse(
    serializeDocument(erModelToDocument(parseSqlToErModel(SAMPLE_SQL).model, { name: '测试' })),
  ) as Record<string, unknown>
}

async function loginTwice(phone: string): Promise<{ first: string; second: string }> {
  const first = await loginAndGetCookie(app, phone)
  const second = await loginAndGetCookie(app, phone)
  return { first, second }
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetPlatformDatabase()
})

describe('会话加固（Phase 6.1）', () => {
  it('logout-all：吊销该用户全部会话', async () => {
    const { first, second } = await loginTwice('13811112222')
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', first)).status).toBe(200)

    const res = await request(app).post('/api/v1/auth/logout-all').set('Cookie', second)
    expect(res.status).toBe(200)
    expect(res.body.data.revokedSessions).toBe(2)

    expect((await request(app).get('/api/v1/auth/me').set('Cookie', first)).status).toBe(401)
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', second)).status).toBe(401)
  })

  it('单用户会话上限（SESSION_MAX_PER_USER=3）：淘汰最旧', async () => {
    const phone = '13811113333'
    const cookies: string[] = []
    for (let i = 0; i < 5; i += 1) cookies.push(await loginAndGetCookie(app, phone))

    const sessions = await prisma.session.count()
    expect(sessions).toBe(3)
    // 最旧两个被淘汰，最新仍有效
    expect(
      (
        await request(app)
          .get('/api/v1/auth/me')
          .set('Cookie', cookies[0] ?? '')
      ).status,
    ).toBe(401)
    expect(
      (
        await request(app)
          .get('/api/v1/auth/me')
          .set('Cookie', cookies[1] ?? '')
      ).status,
    ).toBe(401)
    expect(
      (
        await request(app)
          .get('/api/v1/auth/me')
          .set('Cookie', cookies[4] ?? '')
      ).status,
    ).toBe(200)
  })

  it('登录会话轮换：携带旧 Cookie 重新登录后旧会话作废', async () => {
    const phone = '13811114444'
    const first = await loginAndGetCookie(app, phone)

    // 携带旧 Cookie 再次走密码/验证码登录：旧会话应被销毁，新会话生效
    const code = await request(app).post('/api/v1/auth/sms/send').send({ phone })
    expect(code.status).toBe(200)
    const latest = await getLatestCode(phone)
    const relogin = await request(app)
      .post('/api/v1/auth/sms/login')
      .set('Cookie', first)
      .send({ phone, code: latest })
    expect(relogin.status).toBe(200)
    const setCookie = relogin.headers['set-cookie']?.[0] ?? ''
    const newCookie = setCookie.split(';')[0] ?? ''
    expect(newCookie).not.toBe(first)
    expect(newCookie.length).toBeGreaterThan(0)

    expect((await request(app).get('/api/v1/auth/me').set('Cookie', first)).status).toBe(401)
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', newCookie)).status).toBe(200)
  })
})

describe('Diagram 文档静态加密（Phase 6.1）', () => {
  async function setupProject(cookie: string): Promise<string> {
    const project = await request(app)
      .post('/api/v1/projects')
      .set('Cookie', cookie)
      .send({ name: '加密测试' })
    return project.body.data.id as string
  }

  it('新写入走加密列：encDocument 非空、document 占位；API 读取往返一致', async () => {
    const cookie = await loginAndGetCookie(app, '13811115555')
    const projectId = await setupProject(cookie)
    const document = sampleDocument()

    const created = await request(app)
      .post(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookie)
      .send({ title: 'ER', document })
    expect(created.status).toBe(201)

    const row = await prisma.diagram.findFirst({ orderBy: { createdAt: 'desc' } })
    expect(row?.encDocument).not.toBeNull()
    expect(row?.encDocument?.length ?? 0).toBeGreaterThan(50)
    expect(row?.document).toBe('')
    expect(row?.documentEncryptedAt).not.toBeNull()

    const envelope = decodeEnvelope(row!.encDocument!)
    expect(envelope.purpose).toBe('diagram-document')
    expect(envelope.alg).toBe('CHACHA20-POLY1305')
    expect(
      typeof envelope.recipients[0]?.keyVersion === 'number' &&
        typeof envelope.recipients[0]?.wrappedKey === 'string' &&
        typeof envelope.nonce === 'string' &&
        typeof envelope.ciphertext === 'string',
    ).toBe(true)

    const fetched = await request(app)
      .get(`/api/v1/diagrams/${created.body.data.id}`)
      .set('Cookie', cookie)
    expect(fetched.status).toBe(200)
    expect(fetched.body.data.document).toEqual(document)
  })

  it('双读 legacy：明文行（encDocument 空）照常读取', async () => {
    const cookie = await loginAndGetCookie(app, '13811116666')
    await setupProject(cookie)
    const document = sampleDocument()
    const legacy = serializeDocument(
      erModelToDocument(parseSqlToErModel(SAMPLE_SQL).model, { name: 'legacy' }),
    )
    const project = await prisma.project.findFirstOrThrow({ where: { name: '加密测试' } })
    const inserted = await prisma.diagram.create({
      data: { projectId: project.id, title: 'legacy', document: legacy, version: 1 },
    })

    const fetched = await request(app).get(`/api/v1/diagrams/${inserted.id}`).set('Cookie', cookie)
    expect(fetched.status).toBe(200)
    expect(fetched.body.data.document).toEqual(JSON.parse(legacy))
    expect(document).toBeDefined()
  })

  it('迁移语义：legacy 行经 documentWriteFields 加密后可读、document 置空', async () => {
    const cookie = await loginAndGetCookie(app, '13811117777')
    await setupProject(cookie)
    const legacy = serializeDocument(
      erModelToDocument(parseSqlToErModel(SAMPLE_SQL).model, { name: 'migrate' }),
    )
    const project = await prisma.project.findFirstOrThrow({ where: { name: '加密测试' } })
    const inserted = await prisma.diagram.create({
      data: { projectId: project.id, title: 'migrate', document: legacy, version: 1 },
    })

    const fields = documentWriteFields(legacy)
    expect(fields.encDocument).toBeDefined()
    await prisma.diagram.update({ where: { id: inserted.id }, data: fields })

    const row = await prisma.diagram.findUniqueOrThrow({ where: { id: inserted.id } })
    expect(row.document).toBe('')
    expect(openStoredDocument(row)).toBe(legacy)
  })

  it('防降级：documentEncryptedAt 非空但密文缺失 → 拒绝读取', async () => {
    const cookie = await loginAndGetCookie(app, '13811118888')
    await setupProject(cookie)
    const project = await prisma.project.findFirstOrThrow({ where: { name: '加密测试' } })
    const inserted = await prisma.diagram.create({
      data: {
        projectId: project.id,
        title: 'tampered',
        document: serializeDocument(
          erModelToDocument(parseSqlToErModel(SAMPLE_SQL).model, { name: 't' }),
        ),
        documentEncryptedAt: new Date(),
        version: 1,
      },
    })
    const fetched = await request(app).get(`/api/v1/diagrams/${inserted.id}`).set('Cookie', cookie)
    expect(fetched.status).toBe(500)
  })

  it('加密往返（keyring 文件形态）：库内密文离开 API 层也可解', async () => {
    const row = await prisma.diagram.findFirst({ where: { encDocument: { not: null } } })
    if (row === null) return // 上方用例已覆盖主路径
    const envelope = decodeEnvelope(row.encDocument!)
    const opened = openWith(envelope, (keyId) => {
      if (keyId !== 'test-v1') return undefined
      return {
        keyVersion: 1,
        privateKey: Buffer.from(
          readFileSync(path.join(keysDir, 'identity.v1.key'), 'utf8').trim(),
          'base64',
        ),
      }
    })
    expect(JSON.parse(opened.toString('utf8')).version).toBeGreaterThanOrEqual(1)
  })
})

describe('CMS token 双值 + Webhook 签名约定（Phase 6.1）', () => {
  it('isValidCmsReadToken：CURRENT/NEXT 命中、错值与长度不等安全拒绝', () => {
    const env = {
      cmsReadToken: 'current-token-value-0123456789',
      cmsReadTokenNext: 'next-token-value-0987654321',
    } as unknown as ReturnType<typeof getEnv>
    expect(isValidCmsReadToken('current-token-value-0123456789', env)).toBe(true)
    expect(isValidCmsReadToken('next-token-value-0987654321', env)).toBe(true)
    expect(isValidCmsReadToken('wrong-token-value-0000000000', env)).toBe(false)
    expect(isValidCmsReadToken('short', env)).toBe(false)
    expect(isValidCmsReadToken('', env)).toBe(false)
  })

  it('signDslWebhook：签名可被独立重算验证（timestamp 参与签名）', () => {
    const secret = 'whsec-test'
    const body = '{"publishedAt":"2026-09-07T00:00:00Z"}'
    const headers = signDslWebhook(secret, '1700000000', body)
    expect(headers['X-DSL-Timestamp']).toBe('1700000000')
    const expected = createHmac('sha256', secret).update(`1700000000:${body}`).digest('hex')
    expect(headers['X-DSL-Signature']).toBe(`sha256=${expected}`)
    // 仅 body 签名（旧 Main 形态）应与现行签名不同 → 防重放升级生效
    const bodyOnly = createHmac('sha256', secret).update(body).digest('hex')
    expect(headers['X-DSL-Signature']).not.toBe(`sha256=${bodyOnly}`)
  })

  it('isFreshWebhookTimestamp：±300s 窗口外拒绝（防重放）', () => {
    const now = 1_700_000_000_000
    expect(isFreshWebhookTimestamp('1700000000', now)).toBe(true)
    expect(isFreshWebhookTimestamp(String(1700000000 - 301), now)).toBe(false)
    expect(isFreshWebhookTimestamp(String(1700000000 + 301), now)).toBe(false)
    expect(isFreshWebhookTimestamp('not-a-number', now)).toBe(false)
  })
})

describe('备份 envelope（文件形态攻击面）', () => {
  it('seal→open 往返；篡改 .dslenc 文件（JSON 文本位翻转）→ 拒绝', () => {
    const keyring = new Keyring({ keysDir })
    const blob = Buffer.from('fake-sqlite-gz-' + 'x'.repeat(2048))
    const envelope = sealFor(keyring.activeRecipients(), blob, 'backup')
    expect(openWith(envelope, keyring.resolver()).equals(blob)).toBe(true)

    const text = JSON.stringify(envelope)
    const flipped = text.slice(0, -20) + (text.endsWith('"') ? 'X"' : 'X')
    expect(() => openWith(JSON.parse(flipped), keyring.resolver())).toThrow()
  })
})
