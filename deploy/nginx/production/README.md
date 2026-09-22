# nginx/production —— 七域名生产配置（Phase 6.8）

> 以 `digitalscopelab.com` 为占位基域（现有 Domain Plan 既定域名；如最终域名
> 不同，全局替换即可）。证书路径按 certbot 实际输出调整（见 SSL_TLS_RUNBOOK.md）。
> **每域名一文件**，逐个 `include` 进 http{}；`00-shared` 提供全站公共映射与限流 zone。

## 文件

| 文件                 | 域名                             | upstream / root                                |
| -------------------- | -------------------------------- | ---------------------------------------------- |
| 00-shared-map.conf   | —                                | 公共 map（http2、ws off）+ limit_req zone 定义 |
| 10-main-apex.conf    | digitalscopelab.com + www        | 静态 SSG（vite-ssg：$uri.html + 真 404）       |
| 20-blog.conf         | blog.digitalscopelab.com         | 127.0.0.1:3100（Next）                         |
| 30-diagram.conf      | diagram.digitalscopelab.com      | 根=Landing 静态；/editor/* = 编辑器静态        |
| 40-admin.conf        | admin.digitalscopelab.com        | 静态 SPA（noindex + 建议 IP allowlist）        |
| 50-api.conf          | api.digitalscopelab.com          | 127.0.0.1:3000（Express）                      |
| 60-intelligence.conf | intelligence.digitalscopelab.com | 127.0.0.1:3300（Next）                         |

统一基线：HTTP→HTTPS 301（留 ACME 路径）· TLS1.2/1.3 · HSTS(1y,subDomains)
· nosniff · Referrer-Policy · X-Frame-Options · gzip · 静态资产 immutable 1y ·
HTML no-cache · proxy 透传 X-Request-Id/Real-IP/Forwarded-* · 超时 60s ·
body limit（api 3m / blog 10m / intelligence 3m）。

## 启用

```bash
# /etc/nginx/conf.d/digitalscopelab/ 内逐文件链接或复制后：
nginx -t && systemctl reload nginx
```
