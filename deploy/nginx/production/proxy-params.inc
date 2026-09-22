# 统一反代参数（upstream 为本机 Node 进程） proxy_http_version 1.1; proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For
$proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; # 透传请求
ID（跨层可追踪，api 日志已消费） proxy_set_header X-Request-Id $http_x_request_id;
