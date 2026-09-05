import { Router } from 'express'

import { APP_VERSION } from '@digitalscopelab/config'

import { getEnv } from '../config/env'
import { sendSuccess } from '../lib/response'
import { authRouter } from '../modules/auth/auth.routes'
import { diagramsRouter, projectsRouter } from '../modules/projects/projects.routes'
import { healthRouter } from './health.routes'
import { systemRouter } from './system.routes'

export { healthRouter } from './health.routes'

/**
 * /api/v1 路由聚合。
 * 后续业务（auth、users、projects、diagrams…）在此追加对应的 xxx.routes.ts。
 */
export const apiV1Router = Router()

apiV1Router.get('/', (_req, res) => {
  sendSuccess(res, {
    name: 'DigitalScopeLab API',
    version: APP_VERSION,
    environment: getEnv().nodeEnv,
    endpoints: [
      { method: 'GET', path: '/api/v1/health', summary: '健康检查（存活）' },
      { method: 'GET', path: '/api/v1/health/ready', summary: '健康检查（就绪，含数据库状态）' },
      { method: 'GET', path: '/api/v1/system/info', summary: '系统信息' },
      { method: 'POST', path: '/api/v1/auth/sms/send', summary: '发送短信登录验证码' },
      { method: 'POST', path: '/api/v1/auth/sms/login', summary: '手机验证码登录（自动注册）' },
      { method: 'POST', path: '/api/v1/auth/password/login', summary: '手机号密码登录' },
      { method: 'PUT', path: '/api/v1/auth/password', summary: '设置/修改密码（需登录）' },
      { method: 'GET', path: '/api/v1/auth/me', summary: '当前用户信息（需登录）' },
      { method: 'POST', path: '/api/v1/auth/logout', summary: '退出登录（需登录）' },
      { method: 'POST', path: '/api/v1/auth/email/send', summary: '发送邮箱验证码（绑定用）' },
      { method: 'POST', path: '/api/v1/auth/wechat/qrcode', summary: '获取微信登录二维码票据' },
      { method: 'POST', path: '/api/v1/auth/wechat/poll', summary: '轮询微信登录结果' },
      {
        method: 'POST',
        path: '/api/v1/auth/wechat/bind/qrcode',
        summary: '获取微信绑定票据（需登录）',
      },
      {
        method: 'POST',
        path: '/api/v1/auth/wechat/bind/poll',
        summary: '轮询微信绑定结果（需登录）',
      },
      {
        method: 'POST',
        path: '/api/v1/auth/identities/bind',
        summary: '绑定手机号/邮箱（需登录）',
      },
      { method: 'DELETE', path: '/api/v1/auth/identities/:id', summary: '解绑身份（需登录）' },
      { method: 'PATCH', path: '/api/v1/auth/profile', summary: '更新资料（需登录）' },
      { method: 'GET', path: '/api/v1/projects', summary: '我的项目列表（分页/搜索）' },
      { method: 'POST', path: '/api/v1/projects', summary: '创建项目（需登录）' },
      { method: 'PATCH', path: '/api/v1/projects/:id', summary: '重命名项目' },
      { method: 'DELETE', path: '/api/v1/projects/:id', summary: '删除项目（软删，连带图表）' },
      { method: 'GET', path: '/api/v1/projects/:id/diagrams', summary: '项目内图表列表' },
      { method: 'POST', path: '/api/v1/projects/:id/diagrams', summary: '保存图表到项目' },
      { method: 'GET', path: '/api/v1/diagrams/:id', summary: '读取图表（含文档）' },
      { method: 'PATCH', path: '/api/v1/diagrams/:id', summary: '更新图表（标题/文档）' },
      { method: 'DELETE', path: '/api/v1/diagrams/:id', summary: '删除图表（软删）' },
    ],
  })
})

apiV1Router.use('/health', healthRouter)
apiV1Router.use('/system', systemRouter)
apiV1Router.use('/auth', authRouter)
apiV1Router.use('/projects', projectsRouter)
apiV1Router.use('/diagrams', diagramsRouter)
