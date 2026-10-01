/**
 * AUTH-V2 〇-0 生产/开发引导：给既有管理员补 USERNAME 身份（后台改为账号+密码登录）。
 *
 * 用法：ADMIN_USERNAME=admin ADMIN_PASSWORD='…' npx tsx scripts/seed-admin-username.mjs
 * 行为：找到 PHONE 身份 = SEED_ADMIN_PHONE 的用户（QA 种子管理员），
 *       为其 upsert USERNAME 身份（argon2id）；用户不存在则创建 ADMIN 用户。
 * 幂等：重复执行只更新密码哈希。
 */
import { PrismaClient } from '@prisma/client'
import { hash } from '@node-rs/argon2'

const prisma = new PrismaClient()
const ARGON2 = { memoryCost: 19_456, timeCost: 2, parallelism: 1 }

const username = process.env.ADMIN_USERNAME ?? 'admin'
const password = process.env.ADMIN_PASSWORD ?? 'Qa-Admin-013!'
const phone = process.env.SEED_ADMIN_PHONE ?? '13900001111'
const displayName = process.env.ADMIN_DISPLAY_NAME ?? '平台管理员'

async function main(): Promise<void> {
  if (!/^[a-zA-Z][a-zA-Z0-9_]{2,23}$/.test(username)) {
    throw new Error(`非法用户名：${username}`)
  }
  const taken = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'USERNAME', identifier: username } },
    include: { user: true },
  })
  if (taken !== null && taken.user.role !== 'ADMIN') {
    throw new Error(`用户名已被非管理员用户占用：${username}`)
  }

  const user =
    taken?.user ??
    (
      await prisma.authIdentity.findUnique({
        where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
        include: { user: true },
      })
    )?.user ??
    (await prisma.user.create({
      data: {
        displayName,
        role: 'ADMIN',
        identities: {
          create: { provider: 'PHONE', identifier: phone, verifiedAt: new Date() },
        },
      },
    }))

  const credentialHash = await hash(password, ARGON2)
  await prisma.authIdentity.upsert({
    where: { provider_identifier: { provider: 'USERNAME', identifier: username } },
    create: {
      userId: user.id,
      provider: 'USERNAME',
      identifier: username,
      credentialHash,
      verifiedAt: new Date(),
    },
    update: { credentialHash },
  })
  console.log(`✓ 管理员账号就绪：${username}（userId ${user.id}，角色 ${user.role}）`)
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => void prisma.$disconnect())
