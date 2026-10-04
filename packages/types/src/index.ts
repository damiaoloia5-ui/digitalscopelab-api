/**
 * DigitalScopeLab 统一 API 契约类型。
 *
 * 所有 /api/v1 接口（以及根路径 /health）都遵循这里定义的响应结构，
 * 前端应用与 api-server 共享本文件，避免两端结构漂移。
 */

export const API_PREFIX = '/api/v1' as const

export type ApiEnvironment = 'development' | 'test' | 'staging' | 'production'

export const API_ERROR_CODES = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  AUTHENTICATION_ERROR: 'AUTHENTICATION_ERROR',
  AUTHORIZATION_ERROR: 'AUTHORIZATION_ERROR',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  CAPTCHA_REQUIRED: 'CAPTCHA_REQUIRED',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const

export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES]

export interface ApiErrorBody {
  code: ApiErrorCode
  message: string
  /** 结构化补充信息（如字段级校验错误）；生产环境不会包含堆栈等敏感内容 */
  details?: unknown
}

export interface ApiSuccess<TData> {
  success: true
  data: TData
  message: string | null
}

export interface ApiFailure {
  success: false
  data: null
  error: ApiErrorBody
}

export type ApiResponse<TData> = ApiSuccess<TData> | ApiFailure

/** GET /health 与 GET /api/v1/health */
export interface HealthData {
  status: 'ok'
  service: string
  version: string
  environment: ApiEnvironment
  timestamp: string
  uptimeSeconds: number
}

/** GET /health/ready 与 GET /api/v1/health/ready */
export interface ReadinessData {
  status: 'ok'
  checks: {
    database: 'up' | 'down'
  }
}

/** GET /api/v1/system/info */
export interface SystemInfoData {
  service: string
  version: string
  environment: ApiEnvironment
  nodeVersion: string
  uptimeSeconds: number
}

/** GET /api/v1 接口索引 */
export interface ApiIndexEndpoint {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  summary: string
}

export interface ApiIndexData {
  name: string
  version: string
  environment: ApiEnvironment
  endpoints: ApiIndexEndpoint[]
}

/* ---------------- 认证（ADR-003） ---------------- */

export const AUTH_PROVIDERS = {
  PHONE: 'PHONE',
  WECHAT: 'WECHAT',
  EMAIL: 'EMAIL',
  /** AUTH-V2 〇-0：用户名+密码（本轮前台后台唯一注册登录方式） */
  USERNAME: 'USERNAME',
  /** AUTH-V2 B2：GitHub OAuth（identifier=平台用户 ID，无本地密码） */
  GITHUB: 'GITHUB',
} as const

export type AuthProvider = (typeof AUTH_PROVIDERS)[keyof typeof AUTH_PROVIDERS]

export const USER_ROLES = {
  USER: 'USER',
  ADMIN: 'ADMIN',
} as const

export type UserRole = (typeof USER_ROLES)[keyof typeof USER_ROLES]

/** 脱敏后的身份标识（如 138****5678 / a***@x.com） */
export interface PublicIdentity {
  id: string
  provider: AuthProvider
  identifier: string
  hasPassword: boolean
  verifiedAt: string | null
}

export interface PublicUser {
  id: string
  displayName: string | null
  role: UserRole
  createdAt: string
}

/** POST /auth/sms/login、/auth/password/login、GET /auth/me */
export interface AuthSessionData {
  user: PublicUser
  identities: PublicIdentity[]
}

/** POST /auth/sms/send（devCode 仅 development 环境返回，用于本地联调） */
export interface SendCodeData {
  expiresInSeconds: number
  resendAfterSeconds: number
  devCode?: string
}

/** POST /auth/wechat/qrcode、/auth/wechat/bind/qrcode（mock=true 表示当前为 Mock 渠道） */
export interface WechatQrData {
  ticket: string
  qrPayload: string
  expiresInSeconds: number
  mock: boolean
}

/** POST /auth/wechat/poll */
export type WechatLoginPollData =
  { status: 'pending' } | { status: 'confirmed'; user: PublicUser; identities: PublicIdentity[] }

/** POST /auth/wechat/bind/poll */
export type WechatBindPollData =
  { status: 'pending' } | { status: 'bound'; identities: PublicIdentity[] }

/** POST /auth/identities/bind */
export interface BindIdentityData {
  identities: PublicIdentity[]
}

/** GET /auth/capabilities（前端按真实可用性隐藏禁用入口；AUTH-V2 A6 双轨分组依据） */
export interface AuthCapabilitiesData {
  sms: { enabled: boolean; mock: boolean; selection: string; state: string }
  wechat: { enabled: boolean; mock: boolean; selection: string; state: string }
  email: { enabled: boolean; mock: boolean; selection: string; state: string }
  /** AUTH-V2 B2：GitHub OAuth（凭据齐备即 enabled） */
  github: { enabled: boolean }
}

/* ---------------- 云端项目与图表（P9） ---------------- */

export interface ProjectSummary {
  id: string
  name: string
  description: string | null
  diagramCount: number
  createdAt: string
  updatedAt: string
}

export interface ProjectsListData {
  items: ProjectSummary[]
  total: number
  page: number
  pageSize: number
}

export interface DiagramSummary {
  id: string
  projectId: string
  type: string
  title: string
  version: number
  createdAt: string
  updatedAt: string
}

/** GET /diagrams/:id、POST/PATCH diagrams —— document 为 DiagramDocument（结构见 diagram-core） */
export interface DiagramDetail extends DiagramSummary {
  document: unknown
}

export interface DiagramsListData {
  items: DiagramSummary[]
}

/* ---------------- 管理后台（P10） ---------------- */

export interface AdminOverviewData {
  users: { total: number; createdToday: number; banned: number }
  projects: { total: number; createdToday: number }
  diagrams: {
    total: number
    createdToday: number
    byType: Array<{ type: string; count: number }>
  }
  sessions: { active: number }
}

export interface AdminUserItem {
  id: string
  displayName: string | null
  role: string
  status: string
  createdAt: string
  identities: Array<{ provider: string; identifier: string }>
  projectCount: number
}

export interface AdminProjectItem {
  id: string
  name: string
  ownerLabel: string
  diagramCount: number
  createdAt: string
  updatedAt: string
}

export interface AdminActionLogItem {
  id: string
  adminId: string
  adminName: string | null
  /** 操作归属产品：platform / diagram / blog / main */
  product: string
  action: string
  targetType: string
  targetId: string | null
  detail: string | null
  createdAt: string
}

export interface AdminSystemData {
  version: string
  environment: string
  nodeVersion: string
  uptimeSeconds: number
  memory: { rssMb: number; heapUsedMb: number }
  database: { status: 'up' | 'down'; sizeBytes: number | null }
}

/* ---------------- Blog CMS（Ecosystem v1 / Phase 3，ADR-022） ---------------- */

export type BlogPostKind = 'ARTICLE' | 'NOTE' | 'DEVLOG'
export type BlogPostStatus = 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'ARCHIVED'

export interface BlogPostListItem {
  id: string
  kind: BlogPostKind
  locale: string
  /** 双语形态链接（BLOG-TRANSLATION）：同组 = 同一篇文章的 zh/en 两个 Post；null = 尚无译稿 */
  translationGroupId: string | null
  title: string
  slug: string
  description: string | null
  status: BlogPostStatus
  /** 定时发布时间（ADMIN-V2 #3）：SCHEDULED 状态时为未来时间；其余为 null */
  scheduledAt: string | null
  category: { name: string; slug: string } | null
  tags: string[]
  featured: boolean
  pinned: boolean
  publishedAt: string | null
  updatedAt: string
  editAt: string | null
}

export interface BlogPostDetail extends BlogPostListItem {
  content: string
  seoTitle: string | null
  seoDescription: string | null
  seriesSlug: string | null
  seriesOrder: number | null
  projectId: string | null
  version: string | null
  milestone: string | null
  releaseUrl: string | null
}

/** 系列章节条目（Blog Authoring v1 Phase H：Series Workspace 章节列表/拖拽排序） */
export interface BlogSeriesChapterItem {
  postId: string
  title: string
  order: number
  status: BlogPostStatus
  updatedAt: string
}

export interface BlogSeriesItem {
  id: string
  title: string
  slug: string
  description: string | null
  total: number
  publishedCount: number
  updatedAt: string
  /** 章节（按 order 升序）；Blog Authoring v1 起返回，旧消费方可忽略 */
  chapters?: BlogSeriesChapterItem[]
}

export interface BlogCategoryItem {
  id: string
  name: string
  slug: string
  description: string | null
  order: number
  postCount: number
}

export interface BlogTagItem {
  id: string
  name: string
  slug: string
  description: string | null
  postCount: number
}

export interface BlogOverviewData {
  posts: { total: number; published: number; draft: number; archived: number }
  byKind: Partial<Record<BlogPostKind, number>>
  byLocale: Record<string, number>
  series: number
  projects: number
  categories: number
  tags: number
}

/* ---------------- Open 开源台（ADR-030，2026-10-03） ---------------- */

/** 双语文本（内容级 locale 独立：zhCN 必填；enUS 空串 = 未提供英文） */
export interface LocalizedText {
  zhCN: string
  enUS: string
}

export type OpenProjectStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'
export type OpenReleaseStatus = 'DRAFT' | 'PUBLISHED'
export type OpenReleaseChannel = 'STABLE' | 'BETA'
/** 发行包/项目平台标注（source = 源码包） */
export type OpenPlatform = 'windows' | 'macos' | 'linux' | 'web' | 'cli' | 'script' | 'source'

export interface OpenArtifactItem {
  id: string
  filename: string
  size: number
  sha256: string
  platform: OpenPlatform | string | null
  downloadCount: number
  createdAt: string
}

export interface OpenReleaseItem {
  id: string
  version: string
  channel: OpenReleaseChannel | string
  changelog: LocalizedText | null
  status: OpenReleaseStatus | string
  publishedAt: string | null
  createdAt: string
  artifacts: OpenArtifactItem[]
}

export interface OpenSourceFileItem {
  id: string
  path: string
  language: string
  content: string
  order: number
}

/** 管理端项目条目（含聚合计数；列表与详情同构，详情多 sourceFiles） */
export interface OpenProjectListItem {
  id: string
  slug: string
  name: string
  tagline: LocalizedText
  description: LocalizedText
  tags: string[]
  platforms: string[]
  license: string
  repoUrl: string | null
  status: OpenProjectStatus | string
  featured: boolean
  order: number
  createdAt: string
  updatedAt: string
  releases: OpenReleaseItem[]
  releaseCount: number
  artifactCount: number
  totalDownloads: number
  latestVersion: string | null
}

/** 管理端项目详情（= 列表条目 + 源码文件） */
export interface OpenProjectDetail extends OpenProjectListItem {
  sourceFiles: OpenSourceFileItem[]
}

export interface OpenProjectsListData {
  items: OpenProjectDetail[]
}

export interface OpenAdminOverviewData {
  projects: { total: number; published: number; draft: number }
  releases: { total: number; published: number }
  artifacts: { total: number; totalBytes: number; totalDownloads: number }
}

/** 构建期公开态条目（cms/open/published；管理 id 等内部字段不出公开面） */
export interface OpenPublishedProject {
  slug: string
  name: string
  tagline: LocalizedText
  description: LocalizedText
  tags: string[]
  platforms: string[]
  license: string
  repoUrl: string | null
  featured: boolean
  order: number
  createdAt: string
  updatedAt: string
  totalDownloads: number
  releases: Array<
    Omit<OpenReleaseItem, 'id' | 'status'> & {
      artifacts: Array<Omit<OpenArtifactItem, 'id' | 'createdAt' | 'downloadCount'>>
    }
  >
  sourceFiles: Array<{ path: string; language: string; content: string; order: number }>
}

export interface OpenPublishedBundle {
  projects: OpenPublishedProject[]
  publishedAt: string
}
