/** 维护 CLI 入口（独立于 maintenance.ts：后者被 index.js 打包共享，禁止 auto-run） */
import { prisma } from '../lib/prisma'
import { runMaintenance } from './maintenance'

void runMaintenance()
  .catch((error) => {
    console.error('维护脚本失败：', error)
    process.exitCode = 1
  })
  .finally(() => void prisma.$disconnect())
