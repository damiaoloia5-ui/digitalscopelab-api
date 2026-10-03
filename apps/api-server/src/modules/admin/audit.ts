import { prisma } from '../../lib/prisma'

/**
 * 统一管理操作审计（Phase 2 起带 product 维度）。
 *
 * 所有 admin 写操作必须经 logAdminAction 入库；返回 PrismaPromise，
 * 既可独立 await，也可作为 prisma.$transaction([...]) 数组成员。
 * 事件语义：actor=adminId，product=操作归属产品，action/targetType/targetId
 * 定位资源，detail 为可选 metadata（JSON 序列化）。
 */

export type AuditProduct = 'platform' | 'diagram' | 'blog' | 'main' | 'open'

export interface AuditEvent {
  adminId: string
  /** 操作归属产品；缺省视为平台级操作 */
  product?: AuditProduct
  action: string
  targetType: string
  targetId?: string
  detail?: unknown
}

export function logAdminAction(event: AuditEvent) {
  return prisma.adminActionLog.create({
    data: {
      adminId: event.adminId,
      product: event.product ?? 'platform',
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId ?? null,
      detail: event.detail === undefined ? null : JSON.stringify(event.detail),
    },
  })
}
