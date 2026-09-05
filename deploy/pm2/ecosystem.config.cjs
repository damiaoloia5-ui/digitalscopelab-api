/**
 * DigitalScopeLab API 服务 PM2 配置。
 *
 * 生产服务器仅 1GB RAM：单进程 fork 模式 + 内存上限自动重启。
 * 环境变量（CORS_ORIGINS / DATABASE_URL 等）通过服务器上的 .env
 * 或部署平台注入，不写入本文件。
 *
 * 用法：
 *   pm2 start deploy/pm2/ecosystem.config.cjs --env staging
 *   pm2 start deploy/pm2/ecosystem.config.cjs --env production
 */
module.exports = {
  apps: [
    {
      name: 'digitalscopelab-api',
      cwd: '/opt/digitalscopelab/api-server', // 真实生产路径；bundle 内运行时按 RESTORE.md 迁移后生效
      script: 'dist/index.js',
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '350M',
      kill_timeout: 10000, // 与服务内置优雅退出超时一致
      time: true,
      env_staging: {
        NODE_ENV: 'staging',
        PORT: 3000,
        TRUST_PROXY: 'true',
      },
      env_production: {
        NODE_ENV: 'production',
        PORT: 3000,
        TRUST_PROXY: 'true',
      },
    },
  ],
}
