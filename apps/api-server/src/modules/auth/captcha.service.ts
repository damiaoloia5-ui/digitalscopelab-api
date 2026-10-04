import { randomInt as cryptoRandomInt } from 'node:crypto'

import { getEnv } from '../../config/env'
import { sha256Hex } from '../../lib/crypto'
import { RateLimitError } from '../../lib/errors'
import { prisma } from '../../lib/prisma'
import { CAPTCHA_IP_HOURLY_LIMIT, CAPTCHA_MAX_ATTEMPTS, CAPTCHA_TTL_SECONDS } from './auth.policy'

/**
 * 图形验证码（AUTH-V2 A2）。
 *
 * - 自研 SVG 生成（4 位去歧义字符 + 干扰线），零第三方依赖；
 * - 答案 sha256+PEPPER 哈希落库，一次性消费，单挑战限 3 次尝试；
 * - 与 LoginGuard 联动：连续失败 ≥3 次后登录端点强制校验（路由层执行）；
 * - dev/test 环境保留 id→答案 内存镜像（pickDevCaptchaAnswer），
 *   与验证码 pickDevCode 同一联调模式，生产不存明文。
 */

/** 去歧义字母表：无 I/O/0/1/L */
const CAPTCHA_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CAPTCHA_LENGTH = 4

const CHALLENGE_WIDTH = 150
const CHALLENGE_HEIGHT = 50
const FONT_PALETTE = ['#334155', '#1d4ed8', '#0f766e', '#7c2d12', '#6d28d9']
const NOISE_PALETTE = ['#94a3b8', '#a5b4fc', '#6ee7b7', '#fca5a5']

export interface CaptchaChallengeResult {
  id: string
  svg: string
  expiresInSeconds: number
}

const devAnswers = new Map<string, string>()

export function clearCaptchaDevAnswers(): void {
  devAnswers.clear()
}

/** dev/test 联调便利：按挑战 id 取明文答案（生产恒 undefined） */
export function pickDevCaptchaAnswer(id: string): string | undefined {
  const env = getEnv()
  if (env.nodeEnv !== 'development' && env.nodeEnv !== 'test') return undefined
  return devAnswers.get(id)
}

function randomChar(): string {
  return CAPTCHA_ALPHABET[cryptoRandomInt(0, CAPTCHA_ALPHABET.length)] ?? 'A'
}

function randomAnswer(): string {
  return Array.from({ length: CAPTCHA_LENGTH }, () => randomChar()).join('')
}

/** 含两端的随机整数（答案与渲染参数统一走 CSPRNG，答案不可预测） */
function randRangeInclusive(min: number, max: number): number {
  return cryptoRandomInt(min, max + 1)
}

function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/g, (char) => `&#${char.charCodeAt(0)};`)
}

/** 字符渲染：随机旋转/基线偏移/字号/颜色（数值插值，无用户输入进 SVG） */
function renderAnswerSvg(answer: string): string {
  const parts: string[] = []
  const slotWidth = CHALLENGE_WIDTH / (CAPTCHA_LENGTH + 1)

  for (let index = 0; index < answer.length; index += 1) {
    const char = answer[index] ?? 'A'
    const x = slotWidth * (index + 1) + randRangeInclusive(-6, 6)
    const y = CHALLENGE_HEIGHT / 2 + randRangeInclusive(-4, 6)
    const rotate = randRangeInclusive(-24, 24)
    const fontSize = randRangeInclusive(26, 32)
    const fill = FONT_PALETTE[Math.floor(Math.random() * FONT_PALETTE.length)] ?? '#334155'
    parts.push(
      `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="Georgia,serif" ` +
        `font-size="${fontSize}" font-weight="bold" fill="${fill}" ` +
        `transform="rotate(${rotate} ${x.toFixed(1)} ${y.toFixed(1)})">${escapeXml(char)}</text>`,
    )
  }

  const lines = Array.from({ length: 3 }, () => {
    const stroke = NOISE_PALETTE[Math.floor(Math.random() * NOISE_PALETTE.length)] ?? '#94a3b8'
    return (
      `<line x1="${randRangeInclusive(4, CHALLENGE_WIDTH - 4)}" y1="${randRangeInclusive(4, CHALLENGE_HEIGHT - 4)}" ` +
      `x2="${randRangeInclusive(4, CHALLENGE_WIDTH - 4)}" y2="${randRangeInclusive(4, CHALLENGE_HEIGHT - 4)}" ` +
      `stroke="${stroke}" stroke-width="1.2" stroke-opacity="0.55"/>`
    )
  })

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CHALLENGE_WIDTH}" height="${CHALLENGE_HEIGHT}" ` +
    `viewBox="0 0 ${CHALLENGE_WIDTH} ${CHALLENGE_HEIGHT}" role="img" aria-label="captcha">` +
    `<rect width="${CHALLENGE_WIDTH}" height="${CHALLENGE_HEIGHT}" fill="#f8fafc"/>` +
    lines.join('') +
    parts.join('') +
    `</svg>`
  )
}

function hashCode(answer: string): string {
  return sha256Hex(`CAPTCHA:${answer}:${getEnv().authPepper}`)
}

export async function createCaptchaChallenge(requestIp?: string): Promise<CaptchaChallengeResult> {
  const now = new Date()

  if (requestIp !== undefined && requestIp.length > 0) {
    const ipCount = await prisma.captchaChallenge.count({
      where: {
        requestIp,
        createdAt: { gte: new Date(now.getTime() - 3_600_000) },
      },
    })
    if (ipCount >= CAPTCHA_IP_HOURLY_LIMIT) {
      throw new RateLimitError('图形验证请求过于频繁，请稍后重试')
    }
  }

  // 顺手清理已过期挑战（低频写路径，无需独立 cron）
  await prisma.captchaChallenge.deleteMany({ where: { expiresAt: { lt: now } } })

  const answer = randomAnswer()
  const record = await prisma.captchaChallenge.create({
    data: {
      answerHash: hashCode(answer),
      requestIp: requestIp ?? null,
      expiresAt: new Date(now.getTime() + CAPTCHA_TTL_SECONDS * 1000),
      createdAt: now,
    },
  })

  const env = getEnv()
  if (env.nodeEnv === 'development' || env.nodeEnv === 'test') {
    devAnswers.set(record.id, answer)
    if (devAnswers.size > 200) {
      const oldest = devAnswers.keys().next().value
      if (oldest !== undefined) devAnswers.delete(oldest)
    }
  }

  return { id: record.id, svg: renderAnswerSvg(answer), expiresInSeconds: CAPTCHA_TTL_SECONDS }
}

/** 校验并一次性消费；不存在/过期/已消费/超尝试/答案错误一律 false（不泄露原因） */
export async function verifyCaptchaChallenge(id: string, rawAnswer: string): Promise<boolean> {
  const answer = rawAnswer.trim().toUpperCase()
  if (answer.length !== CAPTCHA_LENGTH) return false

  const record = await prisma.captchaChallenge.findUnique({ where: { id } })
  if (
    record === null ||
    record.consumedAt !== null ||
    record.expiresAt.getTime() <= Date.now() ||
    record.attempts >= CAPTCHA_MAX_ATTEMPTS
  ) {
    return false
  }

  if (hashCode(answer) !== record.answerHash) {
    await prisma.captchaChallenge.update({
      where: { id },
      data: { attempts: { increment: 1 } },
    })
    return false
  }

  await prisma.captchaChallenge.update({
    where: { id },
    data: { consumedAt: new Date() },
  })
  devAnswers.delete(id)
  return true
}
