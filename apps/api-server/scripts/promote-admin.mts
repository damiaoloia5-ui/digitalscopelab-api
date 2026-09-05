/**
 * 提升用户为管理员（本地/运维脚本）。
 * 用法：pnpm --filter @digitalscopelab/api-server exec tsx scripts/promote-admin.mts <手机号>
 */
import { PrismaClient } from '@prisma/client'

const phone = process.argv[2]
if (phone === undefined || !/^1[3-9]\d{9}$/.test(phone)) {
  console.error('用法：tsx scripts/promote-admin.mts <手机号>')
  process.exit(1)
}

const prisma = new PrismaClient()
const identity = await prisma.authIdentity.findUnique({
  where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
})
if (identity === null) {
  console.error(`未找到手机号为 ${phone} 的用户（请先登录一次以创建账户）`)
  process.exit(1)
}
await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
console.log(`✓ 用户 ${phone} 已提升为 ADMIN`)
await prisma.$disconnect()
