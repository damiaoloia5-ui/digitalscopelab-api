import { maskEmail, maskPhone } from '@digitalscopelab/utils'
import type { AuthProvider, PublicIdentity, PublicUser } from '@digitalscopelab/types'

import { getEnv } from '../../config/env'
import { randomSixDigitCode, sha256Hex } from '../../lib/crypto'
import { hashPassword, verifyPassword } from '../../lib/password'
import { prisma } from '../../lib/prisma'
import {
  AuthenticationError,
  ConflictError,
  NotFoundError,
  RateLimitError,
  ValidationError,
} from '../../lib/errors'
import {
  clearMockOutboxes,
  mockEmail,
  mockSms,
  resolveEmailProvider,
  resolveSmsProvider,
  resolveWechatFlow,
  type OutboxMessage,
} from './providers/registry'
import {
  CODE_MAX_ATTEMPTS,
  IP_HOURLY_LIMIT,
  PASSWORD_PATTERN,
  SEND_COOLDOWN_MS,
  TARGET_DAILY_LIMIT,
  VERIFICATION_CODE_TTL_SECONDS,
} from './auth.policy'

/**
 * 认证领域服务（R2 加固版）。
 *
 * 关键变更：
 * - 先经 Provider 发送、成功后才落库 —— 发送失败不消耗冷却/限额；
 * - 渠道与目标判别校验（PHONE↔手机号、EMAIL↔邮箱）；
 * - 微信票据一次性消费（consumeTicket）；
 * - BIND / PASSWORD 用途验证码必须已登录。
 */

export type VerificationChannel = 'SMS' | 'EMAIL'
/** LOGIN=登录即注册；PASSWORD=首设密码；BIND=绑定身份；RESET=忘记密码重置（C1）；DEVICE=后台陌生设备二次验证（A5） */
export type VerificationPurpose = 'LOGIN' | 'PASSWORD' | 'BIND' | 'RESET' | 'DEVICE'

export interface SendCodeInput {
  channel: VerificationChannel
  target: string
  purpose: VerificationPurpose
  requestIp?: string
  now?: Date
}

export interface SendCodeResult {
  expiresInSeconds: number
  resendAfterSeconds: number
}

/** 测试辅助：清空 Mock 发件箱（真实渠道无发件箱概念） */
export function resetMockOutboxes(): void {
  clearMockOutboxes()
}

function hashCode(channel: string, target: string, code: string): string {
  return sha256Hex(`${channel}:${target}:${code}:${getEnv().authPepper}`)
}

export async function sendVerificationCode(input: SendCodeInput): Promise<SendCodeResult> {
  const now = input.now ?? new Date()

  // 限额预检（仅基于已成功发送的记录）
  const recent = await prisma.verificationCode.findFirst({
    where: {
      channel: input.channel,
      target: input.target,
      createdAt: { gte: new Date(now.getTime() - SEND_COOLDOWN_MS) },
    },
    orderBy: { createdAt: 'desc' },
  })
  if (recent !== null) {
    throw new RateLimitError('发送过于频繁，请稍后重试')
  }

  const targetCount = await prisma.verificationCode.count({
    where: {
      channel: input.channel,
      target: input.target,
      createdAt: { gte: new Date(now.getTime() - 24 * 3_600_000) },
    },
  })
  if (targetCount >= TARGET_DAILY_LIMIT) {
    throw new RateLimitError('该账号今日验证码发送次数已达上限')
  }

  if (input.requestIp !== undefined) {
    const ipCount = await prisma.verificationCode.count({
      where: {
        requestIp: input.requestIp,
        createdAt: { gte: new Date(now.getTime() - 3_600_000) },
      },
    })
    if (ipCount >= IP_HOURLY_LIMIT) {
      throw new RateLimitError('当前网络环境请求过于频繁，请稍后重试')
    }
  }

  // 渠道可用性与发送（失败直接抛出，不落库）
  if (input.channel === 'SMS') {
    const { provider } = resolveSmsProvider()
    if (provider === null) throw new AuthenticationError('短信登录暂未开放')
    const code = randomSixDigitCode()
    await provider.sendLoginCode(input.target, code)
    await persistCode(input, code, now)
  } else {
    const { provider } = resolveEmailProvider()
    if (provider === null) throw new AuthenticationError('邮箱验证暂未开放')
    const code = randomSixDigitCode()
    await provider.sendVerificationCode(input.target, code)
    await persistCode(input, code, now)
  }

  return {
    expiresInSeconds: VERIFICATION_CODE_TTL_SECONDS,
    resendAfterSeconds: Math.ceil(SEND_COOLDOWN_MS / 1000),
  }
}

async function persistCode(input: SendCodeInput, code: string, now: Date): Promise<void> {
  await prisma.verificationCode.create({
    data: {
      channel: input.channel,
      target: input.target,
      purpose: input.purpose,
      codeHash: hashCode(input.channel, input.target, code),
      requestIp: input.requestIp,
      createdAt: now,
      expiresAt: new Date(now.getTime() + VERIFICATION_CODE_TTL_SECONDS * 1000),
    },
  })
}

export interface VerifyCodeInput {
  channel: VerificationChannel
  target: string
  purpose: VerificationPurpose
  code: string
  now?: Date
}

export async function verifyCode(input: VerifyCodeInput): Promise<void> {
  const now = input.now ?? new Date()

  const record = await prisma.verificationCode.findFirst({
    where: {
      channel: input.channel,
      target: input.target,
      purpose: input.purpose,
      consumedAt: null,
    },
    orderBy: { createdAt: 'desc' },
  })

  if (record === null || record.expiresAt.getTime() <= now.getTime()) {
    throw new AuthenticationError('验证码错误或已过期')
  }
  if (record.attempts >= CODE_MAX_ATTEMPTS) {
    throw new AuthenticationError('验证码尝试次数过多，请重新获取')
  }
  if (hashCode(input.channel, input.target, input.code) !== record.codeHash) {
    await prisma.verificationCode.update({
      where: { id: record.id },
      data: { attempts: { increment: 1 } },
    })
    throw new AuthenticationError('验证码错误或已过期')
  }

  await prisma.verificationCode.update({
    where: { id: record.id },
    data: { consumedAt: now },
  })
}

export interface UserWithIdentities {
  id: string
  displayName: string | null
  role: string
  status: string
  createdAt: Date
  identities: Array<{
    id: string
    provider: string
    identifier: string
    credentialHash: string | null
    verifiedAt: Date | null
    createdAt: Date
  }>
}

export async function loginByPhoneWithCode(
  phone: string,
  code: string,
  now?: Date,
): Promise<UserWithIdentities> {
  await verifyCode({ channel: 'SMS', target: phone, purpose: 'LOGIN', code, now })

  const existing = await findUserByPhone(phone)
  if (existing !== null) {
    assertUserActive(existing)
    return existing
  }

  return prisma.user.create({
    data: {
      displayName: `用户${phone.slice(-4)}`,
      identities: {
        create: { provider: 'PHONE', identifier: phone, verifiedAt: now ?? new Date() },
      },
    },
    include: { identities: true },
  })
}

export async function findUserByPhone(phone: string): Promise<UserWithIdentities | null> {
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
    include: { user: { include: { identities: true } } },
  })
  return identity?.user ?? null
}

/* ---------------- AUTH-V2 B1：邮箱验证码登录（国际轨，登录即注册） ---------------- */

/** 邮箱本地部分作为默认昵称（截断到 20 位，过滤非常规字符） */
function emailDisplayName(email: string): string {
  const local = email.split('@')[0]?.replace(/[^a-zA-Z0-9._-]/g, '') ?? ''
  const safe = local.slice(0, 20)
  return safe.length > 0 ? `用户${safe}` : `用户${email.slice(0, 8)}`
}

export async function loginByEmailWithCode(
  email: string,
  code: string,
  now?: Date,
): Promise<UserWithIdentities> {
  await verifyCode({ channel: 'EMAIL', target: email, purpose: 'LOGIN', code, now })

  const existing = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'EMAIL', identifier: email } },
    include: { user: { include: { identities: true } } },
  })
  if (existing !== null) {
    assertUserActive(existing.user)
    return existing.user
  }

  return prisma.user.create({
    data: {
      displayName: emailDisplayName(email),
      identities: {
        create: { provider: 'EMAIL', identifier: email, verifiedAt: now ?? new Date() },
      },
    },
    include: { identities: true },
  })
}

/* ---------------- AUTH-V2 本轮最小范围：用户名+密码（前台后台共用） ---------------- */

/** 用户名规则：3-24 位字母数字下划线，字母开头；保留字黑名单防冒充系统账号 */
const USERNAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{2,23}$/
const USERNAME_RESERVED = new Set([
  'admin',
  'root',
  'system',
  'api',
  'dsl',
  'official',
  'support',
  'login',
  'register',
  'user',
  'test',
  'demo',
  'platform',
])

export function validateUsername(username: string): void {
  if (!USERNAME_PATTERN.test(username)) {
    throw new ValidationError('用户名需 3-24 位字母/数字/下划线，且以字母开头')
  }
  if (USERNAME_RESERVED.has(username.toLowerCase())) {
    throw new ConflictError('该用户名已被保留，请换一个')
  }
}

export interface RegisterByUsernameInput {
  username: string
  password: string
  displayName?: string
}

/** 用户名+密码注册（AUTH-V2 〇-0）：建 User + USERNAME 身份（argon2id），返回可登录用户 */
export async function registerByUsername(
  input: RegisterByUsernameInput,
): Promise<UserWithIdentities> {
  validateUsername(input.username)
  if (!PASSWORD_PATTERN.test(input.password)) {
    throw new ValidationError('密码需 8-128 位且包含字母和数字')
  }
  const displayName = input.displayName?.trim() || input.username
  if (displayName.length > 40) {
    throw new ValidationError('昵称最长 40 个字符')
  }

  const existing = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'USERNAME', identifier: input.username } },
    select: { id: true },
  })
  if (existing !== null) {
    throw new ConflictError('该用户名已被注册')
  }

  return prisma.user.create({
    data: {
      displayName,
      identities: {
        create: {
          provider: 'USERNAME',
          identifier: input.username,
          credentialHash: await hashPassword(input.password),
          verifiedAt: new Date(),
        },
      },
    },
    include: { identities: true },
  })
}

export async function loginByUsernamePassword(
  username: string,
  password: string,
): Promise<UserWithIdentities> {
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'USERNAME', identifier: username } },
    include: { user: { include: { identities: true } } },
  })
  if (identity === null || identity.credentialHash === null) {
    throw new AuthenticationError('用户名或密码不正确')
  }
  const ok = await verifyPassword(identity.credentialHash, password)
  if (!ok) {
    throw new AuthenticationError('用户名或密码不正确')
  }
  assertUserActive(identity.user)
  return identity.user
}

/**
 * AUTH-V2 C1：忘记密码重置（后台邮箱降级）。
 * 按用户名定位 + 已绑定邮箱的 RESET 用途验证码 → 替换 USERNAME 密码并吊销全部会话。
 * 定位失败/未绑邮箱一律按验证码错误口径拒绝（不构成存在性预言）。
 */
export async function resetUsernamePassword(input: {
  username: string
  code: string
  newPassword: string
  now?: Date
}): Promise<void> {
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'USERNAME', identifier: input.username } },
    include: { user: { include: { identities: true } } },
  })
  if (identity === null || identity.credentialHash === null) {
    throw new AuthenticationError('验证码错误或已过期')
  }
  const emailIdentity = identity.user.identities.find((item) => item.provider === 'EMAIL')
  if (emailIdentity === undefined) {
    throw new AuthenticationError('验证码错误或已过期')
  }
  await verifyCode({
    channel: 'EMAIL',
    target: emailIdentity.identifier,
    purpose: 'RESET',
    code: input.code,
    now: input.now,
  })
  await prisma.authIdentity.update({
    where: { id: identity.id },
    data: { credentialHash: await hashPassword(input.newPassword) },
  })
  await prisma.session.deleteMany({ where: { userId: identity.userId } })
}

export async function verifyPasswordForUser(
  user: UserWithIdentities,
  phone: string,
  password: string,
): Promise<boolean> {
  const identity = user.identities.find(
    (item) => item.provider === 'PHONE' && item.identifier === phone,
  )
  if (identity?.credentialHash === undefined || identity.credentialHash === null) return false
  return verifyPassword(identity.credentialHash, password)
}

export interface SetPasswordInput {
  userId: string
  newPassword: string
  currentPassword?: string
  smsCode?: string
  /** EMAIL 渠道首设/重置验证码（AUTH-V2 C1：绑定邮箱的用户可走邮箱码） */
  emailCode?: string
}

/**
 * 设置/修改密码（AUTH-V2 A3：USERNAME 与 PHONE 身份均可持有密码）。
 * - 已有密码（USERNAME 或 PHONE 身份）：须验证当前密码后替换；
 * - 尚无密码（纯验证码注册用户）：须短信或邮箱 PASSWORD 用途验证码首设；
 * - 仅 OAuth/邮箱身份且无用户名/手机：诚实拒绝（一期密码只挂 USERNAME/PHONE）。
 */
export async function setPassword(input: SetPasswordInput): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    include: { identities: true },
  })
  if (user === null) throw new AuthenticationError()

  const credentialIdentity =
    user.identities.find((item) => item.provider === 'USERNAME') ??
    user.identities.find((item) => item.provider === 'PHONE')

  if (credentialIdentity === undefined) {
    throw new AuthenticationError('当前账户未绑定用户名或手机号，无法设置密码')
  }

  if (credentialIdentity.credentialHash !== null) {
    if (input.currentPassword === undefined) {
      throw new AuthenticationError('请提供当前密码')
    }
    const valid = await verifyPassword(credentialIdentity.credentialHash, input.currentPassword)
    if (!valid) throw new AuthenticationError('当前密码不正确')
  } else {
    const phoneIdentity = user.identities.find((item) => item.provider === 'PHONE')
    const emailIdentity = user.identities.find((item) => item.provider === 'EMAIL')
    if (input.smsCode !== undefined && phoneIdentity !== undefined) {
      await verifyCode({
        channel: 'SMS',
        target: phoneIdentity.identifier,
        purpose: 'PASSWORD',
        code: input.smsCode,
      })
    } else if (input.emailCode !== undefined && emailIdentity !== undefined) {
      await verifyCode({
        channel: 'EMAIL',
        target: emailIdentity.identifier,
        purpose: 'PASSWORD',
        code: input.emailCode,
      })
    } else {
      throw new AuthenticationError('首次设置密码需要短信或邮箱验证码')
    }
  }

  await prisma.authIdentity.update({
    where: { id: credentialIdentity.id },
    data: { credentialHash: await hashPassword(input.newPassword) },
  })
}

/* ---------------- AUTH-V2 B2：GitHub OAuth（登录即注册 / 绑定） ---------------- */

export interface GithubProfileInput {
  githubId: string
  login: string
  email: string | null
}

/** 首登即注册：建 User（displayName=login）+ GITHUB 身份；email 可用且未被占用则附建 EMAIL 身份 */
export async function loginByGithubProfile(
  profile: GithubProfileInput,
): Promise<UserWithIdentities> {
  const existing = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'GITHUB', identifier: profile.githubId } },
    include: { user: { include: { identities: true } } },
  })
  if (existing !== null) {
    assertUserActive(existing.user)
    return existing.user
  }

  return prisma.user.create({
    data: {
      displayName: profile.login.slice(0, 40),
      identities: {
        create: [
          { provider: 'GITHUB', identifier: profile.githubId, verifiedAt: new Date() },
          ...(await attachableEmailIdentity(profile.email)),
        ],
      },
    },
    include: { identities: true },
  })
}

/** 绑定 GitHub 身份到既有用户（OAuth 回调 bind 模式） */
export async function bindGithubIdentity(
  userId: string,
  profile: GithubProfileInput,
): Promise<UserWithIdentities> {
  await ensureIdentityAvailable('GITHUB', profile.githubId)
  await prisma.authIdentity.create({
    data: { userId, provider: 'GITHUB', identifier: profile.githubId, verifiedAt: new Date() },
  })
  return getUserWithIdentities(userId)
}

/** 邮箱未被其他账户占用时才附建（GitHub 已验证 primary 邮箱 → verifiedAt=now） */
async function attachableEmailIdentity(
  email: string | null,
): Promise<Array<{ provider: string; identifier: string; verifiedAt: Date }>> {
  if (email === null || email.length === 0) return []
  const taken = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'EMAIL', identifier: email } },
    select: { id: true },
  })
  if (taken !== null) return []
  return [{ provider: 'EMAIL', identifier: email, verifiedAt: new Date() }]
}

export function assertUserActive(user: { status: string }): void {
  if (user.status !== 'ACTIVE') {
    throw new AuthenticationError('账户已被禁用，请联系支持')
  }
}

/* ---------------- 微信（票据一次性消费） ---------------- */

export async function loginByWechatTicket(ticket: string): Promise<UserWithIdentities> {
  const { flow } = resolveWechatFlow()
  if (flow === null) throw new AuthenticationError('微信登录暂未开放')

  const consumed = flow.consumeTicket(ticket)
  if (consumed === null || consumed.mode !== 'login') {
    throw new AuthenticationError('二维码已失效或已被使用，请刷新后重试')
  }

  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'WECHAT', identifier: consumed.openid } },
    include: { user: { include: { identities: true } } },
  })
  if (identity !== null) {
    assertUserActive(identity.user)
    return identity.user
  }

  return prisma.user.create({
    data: {
      displayName: `微信用户${consumed.openid.slice(-4)}`,
      identities: {
        create: { provider: 'WECHAT', identifier: consumed.openid, verifiedAt: new Date() },
      },
    },
    include: { identities: true },
  })
}

export async function bindWechatTicket(
  ticket: string,
  userId: string,
): Promise<UserWithIdentities> {
  const { flow } = resolveWechatFlow()
  if (flow === null) throw new AuthenticationError('微信登录暂未开放')

  const consumed = flow.consumeTicket(ticket)
  if (consumed === null || consumed.mode !== 'bind' || consumed.userId !== userId) {
    throw new AuthenticationError('二维码已失效或已被使用，请刷新后重试')
  }

  await ensureIdentityAvailable('WECHAT', consumed.openid)
  await prisma.authIdentity.create({
    data: { userId, provider: 'WECHAT', identifier: consumed.openid, verifiedAt: new Date() },
  })
  return getUserWithIdentities(userId)
}

/* ---------------- 身份绑定 ---------------- */

export interface BindIdentityInput {
  userId: string
  provider: 'PHONE' | 'EMAIL'
  identifier: string
  code: string
}

export async function bindIdentity(input: BindIdentityInput): Promise<UserWithIdentities> {
  const channel: VerificationChannel = input.provider === 'PHONE' ? 'SMS' : 'EMAIL'
  await verifyCode({ channel, target: input.identifier, purpose: 'BIND', code: input.code })

  await ensureIdentityAvailable(input.provider, input.identifier)
  await prisma.authIdentity.create({
    data: {
      userId: input.userId,
      provider: input.provider,
      identifier: input.identifier,
      verifiedAt: new Date(),
    },
  })
  return getUserWithIdentities(input.userId)
}

export async function unbindIdentity(userId: string, identityId: string): Promise<void> {
  const identity = await prisma.authIdentity.findUnique({ where: { id: identityId } })
  if (identity === null || identity.userId !== userId) {
    throw new NotFoundError('身份不存在')
  }

  // AUTH-V2：五种身份均为可登录身份（PHONE/WECHAT/USERNAME/EMAIL/GITHUB）——
  // 最后一个身份不可解绑，防止账户自锁
  const remaining = await prisma.authIdentity.count({
    where: { userId, id: { not: identityId } },
  })
  if (remaining === 0) {
    throw new ConflictError('不能解绑最后一个可登录身份，请先绑定其他登录方式')
  }

  await prisma.authIdentity.delete({ where: { id: identityId } })
}

export async function updateDisplayName(userId: string, displayName: string): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { displayName } })
}

async function ensureIdentityAvailable(provider: string, identifier: string): Promise<void> {
  const existing = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider, identifier } },
    select: { id: true },
  })
  if (existing !== null) {
    throw new ConflictError('该身份已绑定其他账户')
  }
}

async function getUserWithIdentities(userId: string): Promise<UserWithIdentities> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { identities: true },
  })
  if (user === null) throw new AuthenticationError()
  return user
}

/* ---------------- 对外展示 ---------------- */

export function maskIdentifier(provider: string, identifier: string): string {
  if (provider === 'PHONE') return maskPhone(identifier)
  if (provider === 'EMAIL') return maskEmail(identifier)
  if (identifier.length > 8) return `${identifier.slice(0, 4)}****${identifier.slice(-2)}`
  return '****'
}

export function toPublicUser(user: UserWithIdentities): PublicUser {
  return {
    id: user.id,
    displayName: user.displayName,
    role: user.role === 'ADMIN' ? 'ADMIN' : 'USER',
    createdAt: user.createdAt.toISOString(),
  }
}

export function toPublicIdentity(identity: {
  id: string
  provider: string
  identifier: string
  credentialHash: string | null
  verifiedAt: Date | null
}): PublicIdentity {
  const provider: AuthProvider =
    identity.provider === 'PHONE'
      ? 'PHONE'
      : identity.provider === 'EMAIL'
        ? 'EMAIL'
        : identity.provider === 'USERNAME'
          ? 'USERNAME'
          : identity.provider === 'GITHUB'
            ? 'GITHUB'
            : 'WECHAT'
  return {
    id: identity.id,
    provider,
    identifier: maskIdentifier(provider, identity.identifier),
    hasPassword: identity.credentialHash !== null,
    verifiedAt: identity.verifiedAt?.toISOString() ?? null,
  }
}

/** 开发/测试环境联调便利：从 Mock 发件箱取该目标最近一条验证码 */
export function pickDevCode(target: string): string | undefined {
  const env = getEnv()
  if (env.nodeEnv !== 'development' && env.nodeEnv !== 'test') return undefined
  return pickFromOutbox(mockSms.outbox, target) ?? pickFromOutbox(mockEmail.outbox, target)
}

function pickFromOutbox(outbox: OutboxMessage[], target: string): string | undefined {
  for (let index = outbox.length - 1; index >= 0; index -= 1) {
    const message = outbox[index]
    if (message !== undefined && message.target === target) return message.code
  }
  return undefined
}
