/**
 * Blog slug 建议技术词表（Blog Authoring v1.1，Audit #3）。
 *
 * 跨仓契约说明：admin-web 在 authoring/glossary.ts 自持同词表同策略，
 * 双方不共享代码（两 app 各自实现），由双侧测试对齐同一验收样例：
 * - 「Ubuntu服务器部署Nginx完整教程」→ ubuntu-server-deploy-nginx-full-tutorial
 * - 「从零搭建个人服务器」→ from-scratch-build-<拼音>-server
 *
 * 多值词条（如 教程 tutorial/guide）取首个值参与候选构造。
 */

export interface SlugGlossaryEntry {
  /** 中文词（2-4 字，供中文段贪心最长匹配） */
  zh: string
  /** 英文 slug 词（按优先级排序，首个为默认） */
  en: string[]
}

export const SLUG_GLOSSARY: readonly SlugGlossaryEntry[] = [
  { zh: '服务器', en: ['server'] },
  { zh: '部署', en: ['deploy', 'deployment'] },
  { zh: '完整', en: ['full', 'complete'] },
  { zh: '教程', en: ['tutorial', 'guide'] },
  { zh: '配置', en: ['config', 'setup'] },
  { zh: '入门', en: ['intro', 'getting-started'] },
  { zh: '实践', en: ['practice'] },
  { zh: '指南', en: ['guide'] },
  { zh: '安装', en: ['install'] },
  { zh: '优化', en: ['optimize'] },
  { zh: '性能', en: ['performance'] },
  { zh: '安全', en: ['security'] },
  { zh: '架构', en: ['architecture'] },
  { zh: '数据库', en: ['database'] },
  { zh: '缓存', en: ['cache'] },
  { zh: '监控', en: ['monitoring'] },
  { zh: '测试', en: ['testing'] },
  { zh: '调试', en: ['debug'] },
  { zh: '笔记', en: ['note'] },
  { zh: '系列', en: ['series'] },
  { zh: '基础', en: ['basic'] },
  { zh: '高级', en: ['advanced'] },
  { zh: '深入', en: ['deep-dive'] },
  { zh: '实战', en: ['real-world'] },
  { zh: '快速', en: ['quick'] },
  { zh: '最佳实践', en: ['best-practices'] },
  { zh: '坑', en: ['pitfalls'] },
  { zh: '解决', en: ['fix'] },
  { zh: '问题', en: ['problem'] },
  { zh: '方案', en: ['solution'] },
  { zh: '从零', en: ['from-scratch'] },
  { zh: '搭建', en: ['build'] },
  { zh: '使用', en: ['use', 'using'] },
  { zh: '理解', en: ['understanding'] },
  { zh: '原理', en: ['principle'] },
  { zh: '源码', en: ['source-code'] },
  { zh: '实现', en: ['implement'] },
  { zh: '设计', en: ['design'] },
  { zh: '前端', en: ['frontend'] },
  { zh: '后端', en: ['backend'] },
  { zh: '运维', en: ['ops', 'devops'] },
  { zh: '工具', en: ['tool'] },
  { zh: '命令', en: ['command'] },
  { zh: '脚本', en: ['script'] },
  { zh: '自动化', en: ['automation'] },
  { zh: '容器', en: ['docker', 'container'] },
  { zh: '编排', en: ['k8s'] },
  { zh: '证书', en: ['certificate'] },
  { zh: '域名', en: ['domain'] },
  { zh: '反向代理', en: ['reverse-proxy'] },
  { zh: '负载均衡', en: ['load-balance'] },
  { zh: '队列', en: ['queue'] },
  { zh: '消息', en: ['message'] },
  { zh: '接口', en: ['api'] },
  { zh: '认证', en: ['auth'] },
  { zh: '权限', en: ['rbac'] },
  { zh: '工作流', en: ['workflow'] },
  { zh: '构建', en: ['build-pipeline'] },
  { zh: '发布', en: ['release', 'deploy'] },
  { zh: '回滚', en: ['rollback'] },
  { zh: '备份', en: ['backup'] },
  { zh: '恢复', en: ['restore'] },
  { zh: '迁移', en: ['migration'] },
  { zh: '升级', en: ['upgrade'] },
  { zh: '网络', en: ['network'] },
  { zh: '协议', en: ['protocol'] },
  { zh: '加密', en: ['encryption'] },
  { zh: '压缩', en: ['compression'] },
  { zh: '日志', en: ['logging'] },
  { zh: '追踪', en: ['tracing'] },
]

/** 中文词 → 首选英文 slug 词 */
export const SLUG_GLOSSARY_MAP: ReadonlyMap<string, string> = new Map(
  SLUG_GLOSSARY.map((entry) => [entry.zh, entry.en[0] ?? '']),
)

/** 词表中最长中文词条长度（贪心匹配上限） */
export const SLUG_GLOSSARY_MAX_ZH_LENGTH = SLUG_GLOSSARY.reduce(
  (max, entry) => Math.max(max, entry.zh.length),
  2,
)

/**
 * 候选②要剔除的「虚词」英文映射（从零/入门等修饰词）：
 * 去掉后仍能保留标题核心词，得到更短的备选。
 */
export const SLUG_FILLER_WORDS: readonly string[] = ['from-scratch', 'intro', 'getting-started']
