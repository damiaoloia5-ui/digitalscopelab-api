import { Router } from 'express'

import { APP_VERSION } from '@digitalscopelab/config'

import { getEnv } from '../config/env'
import { sendSuccess } from '../lib/response'
import { authRouter } from '../modules/auth/auth.routes'
import { analyticsRouter } from '../modules/analytics/analytics.routes'
import { adminRouter, diagramAdminRouter } from '../modules/admin/admin.routes'
import { blogAuthoringRouter } from '../modules/blog/blog-authoring.routes'
import { blogAdminRouter } from '../modules/blog/blog.routes'
import {
  blogAdminInteractivityRouter,
  blogPublicInteractivityRouter,
  mountPostCommentRoutes,
} from '../modules/blog/blog-interactivity.routes'
import { mediaPublicRouter } from '../modules/blog/media.routes'
import { mainAdminRouter, mainCmsPublicRouter } from '../modules/main-cms/main.routes'
import { mainRebuildRouter } from '../modules/main-cms/main-rebuild.routes'
import { createIntelligenceAdminRouter } from '../modules/intelligence/intelligence.routes'
import { toolsAdminRouter } from '../modules/tools-analytics/tools-analytics.routes'
import { ecoOverviewRouter } from '../modules/overview/eco-overview.routes'
import { openAdminRouter, openCmsPublicRouter } from '../modules/open/open.routes'
import { openDownloadRouter } from '../modules/open/open-download.routes'
import { openRebuildRouter } from '../modules/open/open-rebuild.routes'
import { openDeploymentWorkerRouter } from '../modules/open/deployment.routes'
import { diagramsRouter, projectsRouter } from '../modules/projects/projects.routes'
import { healthRouter } from './health.routes'
import { systemRouter } from './system.routes'
import { siteConfigRouter } from './site-config.routes'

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
      { method: 'GET', path: '/api/v1/site-config', summary: '公开站点配置（站点公告/维护位）' },
      { method: 'GET', path: '/api/v1/auth/capabilities', summary: '各登录方式可用性' },
      { method: 'POST', path: '/api/v1/auth/sms/send', summary: '发送短信登录验证码（LOGIN）' },
      { method: 'POST', path: '/api/v1/auth/sms/login', summary: '手机验证码登录（自动注册）' },
      { method: 'POST', path: '/api/v1/auth/password/login', summary: '手机号密码登录' },
      { method: 'PUT', path: '/api/v1/auth/password', summary: '设置/修改密码（需登录）' },
      { method: 'GET', path: '/api/v1/auth/me', summary: '当前用户信息（需登录）' },
      { method: 'POST', path: '/api/v1/auth/logout', summary: '退出登录（需登录）' },
      {
        method: 'POST',
        path: '/api/v1/auth/email/send',
        summary: '发送邮箱验证码（BIND，需登录）',
      },
      {
        method: 'POST',
        path: '/api/v1/auth/sms/bind-send',
        summary: '发送绑定手机验证码（BIND，需登录）',
      },
      {
        method: 'POST',
        path: '/api/v1/auth/password/send-code',
        summary: '发送密码设置验证码（PASSWORD，需登录）',
      },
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
      { method: 'GET', path: '/api/v1/admin/overview', summary: '运营总览（需管理员）' },
      {
        method: 'GET',
        path: '/api/v1/admin/users',
        summary: '用户列表（搜索/分页，管理员可见完整标识）',
      },
      { method: 'PATCH', path: '/api/v1/admin/users/:id/status', summary: '封禁/解封用户' },
      { method: 'GET', path: '/api/v1/admin/projects', summary: '全部项目列表' },
      { method: 'GET', path: '/api/v1/admin/logs', summary: '管理员操作审计（含 product 维度）' },
      { method: 'GET', path: '/api/v1/admin/system', summary: '系统状态（内存/DB）' },
      { method: 'GET/PUT', path: '/api/v1/admin/config', summary: '站点配置 KV' },
      {
        method: 'GET',
        path: '/api/v1/admin/diagram/projects',
        summary: 'Diagram 产品命名空间：项目列表（与 /admin/projects 同构）',
      },
      {
        method: 'GET',
        path: '/api/v1/admin/diagram/analytics',
        summary: 'Diagram 产品命名空间：使用统计（与 /admin/analytics 同构）',
      },
      {
        method: 'GET',
        path: '/api/v1/admin/blog/overview',
        summary: 'Blog CMS：内容总览（未配置 BLOG_DATABASE_URL 时 503）',
      },
      {
        method: 'GET/POST',
        path: '/api/v1/admin/blog/posts',
        summary: 'Blog CMS：文章列表（筛选/分页）/ 新建草稿',
      },
      {
        method: 'GET/PATCH',
        path: '/api/v1/admin/blog/posts/:id',
        summary: 'Blog CMS：文章详情 / 更新（元数据 + Markdown 源文）',
      },
      {
        method: 'POST',
        path: '/api/v1/admin/blog/posts/:id/publish',
        summary: 'Blog CMS：发布（快照 Revision + 置 PUBLISHED）',
      },
      {
        method: 'POST',
        path: '/api/v1/admin/blog/posts/:id/unpublish',
        summary: 'Blog CMS：下线（PUBLISHED → DRAFT）',
      },
      {
        method: 'GET/POST/PATCH',
        path: '/api/v1/admin/blog/series(/:id)',
        summary: 'Blog CMS：系列管理',
      },
      {
        method: 'GET/PATCH',
        path: '/api/v1/admin/blog/taxonomy(/:kind/:id)',
        summary: 'Blog CMS：分类与标签管理',
      },
      {
        method: 'GET',
        path: '/api/v1/admin/blog/dashboard',
        summary: 'Blog Authoring：写作工作台聚合（继续写作/系列进度/草稿健康度）',
      },
      {
        method: 'POST',
        path: '/api/v1/admin/blog/posts/:id/preview/body',
        summary: 'Blog Authoring：未保存草稿预览（以 body.content 走 Blog 渲染管线）',
      },
      {
        method: 'GET',
        path: '/api/v1/admin/blog/slug-suggest',
        summary: 'Blog Authoring：slug 建议（中文拼音候选 + 可用性标注）',
      },
      {
        method: 'POST',
        path: '/api/v1/admin/blog/posts/:id/preflight',
        summary: 'Blog Authoring：发布预检（只读规则检查）',
      },
      {
        method: 'GET',
        path: '/api/v1/admin/blog/posts/:id/revisions(/:rid|/diff|/:rid/restore)',
        summary: 'Blog Authoring：Revision 历史 / 详情 / LCS 行级 diff / 恢复为草稿工作副本',
      },
      {
        method: 'POST/GET/PATCH/DELETE',
        path: '/api/v1/admin/blog/media(/:id)',
        summary: 'Blog Authoring：媒体库（魔数校验上传 / 引用计数 / alt·caption 维护）',
      },
      {
        method: 'POST',
        path: '/api/v1/admin/blog/import/url',
        summary: 'Blog Authoring：URL 导入（SSRF 防护 + 保守 HTML 清洗）',
      },
      {
        method: 'GET',
        path: '/api/v1/admin/blog/ai/status',
        summary: 'Blog Authoring：AI 能力状态（未配置 Provider 时恒为本地建议）',
      },
      {
        method: 'GET',
        path: '/api/v1/media/:key',
        summary: '媒体公读（严格 key 正则 + immutable 缓存；无需鉴权）',
      },
      {
        method: 'GET',
        path: '/api/v1/admin/main/overview',
        summary: 'Main CMS：内容总览与发布状态（未配置 MAIN_DATABASE_URL 时 503）',
      },
      {
        method: 'GET/PUT/DELETE',
        path: '/api/v1/admin/main/services(/:id)',
        summary: 'Main CMS：产品矩阵（双语 + 不变式校验）',
      },
      {
        method: 'GET/PUT',
        path: '/api/v1/admin/main/tools|tool-groups',
        summary: 'Main CMS：工具矩阵与分组',
      },
      {
        method: 'GET/PUT/DELETE',
        path: '/api/v1/admin/main/updates(/:id)',
        summary: 'Main CMS：更新日志',
      },
      {
        method: 'POST',
        path: '/api/v1/admin/main/publish',
        summary: 'Main CMS：发布（全量校验→快照→HMAC Webhook→记录）',
      },
      {
        path: '/api/v1/hooks/main/rebuild',
        method: 'POST',
        auth: 'HMAC（X-DSL-Timestamp/X-DSL-Signature；MAIN_REBUILD_SECRET 双值 + 防重放）',
        summary: 'Main 重建触发接收端（P1-2）',
      },
      {
        method: 'GET|POST|PATCH',
        path: '/api/v1/admin/intelligence/*',
        auth: 'requireAdmin（会话）+ 服务端 X-Service-Token 代理（浏览器不持有 token）',
        summary: 'Intelligence 运营面代理：overview/articles/jobs/briefs/insights（P1-1）',
      },
      {
        method: 'GET',
        path: '/api/v1/cms/main/published',
        summary: '构建期快照读取（X-CMS-Token，main 仓 provider 消费）',
      },
      {
        method: 'GET/POST/PATCH/DELETE',
        path: '/api/v1/admin/open/projects(/:id)',
        summary: 'Open 开源台：项目 CRUD 与上下架（未配置 OPEN_DATABASE_URL 时 503）',
      },
      {
        method: 'GET/POST/PATCH/DELETE',
        path: '/api/v1/admin/open/(projects/:id/releases|releases/:id(/publish|/unpublish)|releases/:id/artifacts|artifacts/:id)',
        summary: 'Open 开源台：版本管理与发行包上传/删除（multipart 流式 sha256）',
      },
      {
        method: 'GET/POST/PATCH/DELETE',
        path: '/api/v1/admin/open/(projects/:id/source-files|source-files/:id)',
        summary: 'Open 开源台：源码文件（代码内容）管理',
      },
      {
        method: 'POST',
        path: '/api/v1/admin/open/rebuild',
        summary: 'Open 开源台：手动触发前台重建 Webhook',
      },
      {
        method: 'GET',
        path: '/api/v1/open/dl/:slug/:version/:filename',
        summary: 'Open 公开下载（匿名+限流+计数；生产 X-Accel-Redirect）',
      },
      {
        method: 'GET',
        path: '/api/v1/cms/open/published',
        summary: 'Open 构建期公开态读取（X-CMS-Token，open 仓 provider 消费）',
      },
      {
        path: '/api/v1/hooks/open/rebuild',
        method: 'POST',
        auth: 'HMAC（X-DSL-Timestamp/X-DSL-Signature；OPEN_REBUILD_SECRET 双值 + 防重放）',
        summary: 'Open 前台重建触发接收端（ADR-030）',
      },
      { method: 'POST', path: '/api/v1/analytics/events', summary: '批量上报使用事件（≤20/次）' },
    ],
  })
})

apiV1Router.use('/health', healthRouter)
apiV1Router.use('/system', systemRouter)
// 公开站点配置（站点公告横幅；30s 缓存，见 site-config.routes.ts）
apiV1Router.use('/site-config', siteConfigRouter)
apiV1Router.use('/auth', authRouter)
apiV1Router.use('/projects', projectsRouter)
apiV1Router.use('/diagrams', diagramsRouter)
apiV1Router.use('/admin', adminRouter)
apiV1Router.use('/admin/diagram', diagramAdminRouter)
apiV1Router.use('/admin/blog', blogAdminRouter)
apiV1Router.use('/admin/blog', blogAuthoringRouter)
apiV1Router.use('/admin/blog', blogAdminInteractivityRouter)
apiV1Router.use('/admin/main', mainAdminRouter)
apiV1Router.use('/cms/main', mainCmsPublicRouter)
// Blog 互动层公开端点（评论/留言/公告，匿名+限流+审核制，BLOG-INTERACTIVITY）
// 文章评论挂在 /blog/posts/:slug/comments（与留言板同前缀，统一 /blog 命名空间）
apiV1Router.use('/blog', blogPublicInteractivityRouter)
mountPostCommentRoutes(blogPublicInteractivityRouter)

// Phase 6.8 P1-2：Main 重建触发接收端（HMAC 保护，与发送端同仓部署时的闭环）
apiV1Router.use('/hooks/main', mainRebuildRouter)
// Phase 6.8 P1-1：Admin Intelligence 运营面（requireAdmin 认证代理 → intelligence server）
apiV1Router.use('/admin/intelligence', createIntelligenceAdminRouter())
// Round-2 §11：Admin Tools 运营/分析（只读日聚合，LOCAL_SAMPLE/LIVE 诚实标记）
apiV1Router.use('/admin/tools', toolsAdminRouter)
// W1.1 Phase 1 / Task C：生态健康概览（只读六面状态卡，60s 缓存）
apiV1Router.use('/admin/overview/eco', ecoOverviewRouter)
// Open 开源台（ADR-030）：管理端 + 构建期公开态 + 匿名下载 + 重建接收端
apiV1Router.use('/admin/open', openAdminRouter)
apiV1Router.use('/cms/open', openCmsPublicRouter)
apiV1Router.use('/open', openDownloadRouter)
apiV1Router.use('/hooks/open', openRebuildRouter)
apiV1Router.use('/hooks/open/worker', openDeploymentWorkerRouter)
apiV1Router.use('/media', mediaPublicRouter)
apiV1Router.use('/analytics', analyticsRouter)
