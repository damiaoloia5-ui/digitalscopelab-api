import { createHmac, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { isFreshWebhookTimestamp } from '../../lib/webhook'
import { sendSuccess } from '../../lib/response'
import {
  acceptOpenReceipt,
  claimOpenDeployment,
  receiptSchema,
  targetSchema,
} from './deployment.service'

/** Dedicated worker credential: never reuse CMS read credentials or browser sessions. */
export const openDeploymentWorkerRouter = Router()
openDeploymentWorkerRouter.use((req, res, next) => {
  res.set('Cache-Control', 'no-store')
  const secrets = [
    process.env.OPEN_BUILD_WORKER_SECRET,
    process.env.OPEN_BUILD_WORKER_SECRET_NEXT,
  ].filter((secret): secret is string => secret !== undefined && secret.length >= 32)
  const timestamp = req.header('X-DSL-Timestamp') ?? ''
  const signature = req.header('X-DSL-Signature') ?? ''
  const raw = req.rawBody
  if (secrets.length === 0) {
    res.status(503).json({ error: '构建执行端未配置' })
    return
  }
  if (
    raw === undefined ||
    !isFreshWebhookTimestamp(timestamp) ||
    !/^sha256=[a-f0-9]{64}$/.test(signature) ||
    !secrets.some((secret) =>
      timingSafeEqual(
        Buffer.from(createHmac('sha256', secret).update(`${timestamp}:${raw}`).digest('hex')),
        Buffer.from(signature.slice(7)),
      ),
    )
  ) {
    res.status(401).json({ error: '执行端认证失败' })
    return
  }
  next()
})
openDeploymentWorkerRouter.post('/claim', async (req, res, next) => {
  try {
    const target = targetSchema.parse(req.body.targetEnvironment)
    if (target !== (process.env.OPEN_DEPLOY_TARGET ?? 'local')) {
      res.status(403).json({ error: '执行端目标环境不匹配' })
      return
    }
    sendSuccess(res, await claimOpenDeployment(target))
  } catch (error) {
    next(error)
  }
})
openDeploymentWorkerRouter.post('/receipt', async (req, res, next) => {
  try {
    const receipt = receiptSchema.parse(req.body)
    if (receipt.targetEnvironment !== (process.env.OPEN_DEPLOY_TARGET ?? 'local')) {
      res.status(403).json({ error: '执行端目标环境不匹配' })
      return
    }
    sendSuccess(res, await acceptOpenReceipt(receipt))
  } catch (error) {
    next(error)
  }
})
