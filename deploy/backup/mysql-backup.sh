#!/usr/bin/env bash
# DigitalScopeLab —— MySQL 备份（dsl_blog + dsl_main，Ecosystem v1 / Phase 8D）
# 建议以 cron 执行（每日）：30 3 * * * /opt/digitalscopelab/deploy/backup/mysql-backup.sh >> /var/log/dsl-mysql-backup.log 2>&1
#
# 凭据：不接收命令行参数；使用 ~/.my.cnf 或环境变量（MYSQL_PWD 等由
# mysqldump 原生支持）。禁止在生产使用 root 常驻应用账号执行本脚本以外
# 的日常运行（见 mysql-accounts.sql.example 最小权限划分）。
set -euo pipefail

BACKUP_ROOT="${DSL_MYSQL_BACKUP_ROOT:-/var/backups/digitalscopelab/mysql}"
DATE="$(date +%Y%m%d-%H%M)"
RETENTION_DAYS="${DSL_MYSQL_BACKUP_RETENTION_DAYS:-7}"
REMOTE_TARGET="${DSL_BACKUP_REMOTE_TARGET:-}"   # 可选：rsync 异地目标

DATABASES=("${DSL_MYSQL_DATABASES:-dsl_blog dsl_main}")

mkdir -p "${BACKUP_ROOT}"

for db in "${DATABASES[@]}"; do
  echo "==> mysqldump ${db}"
  # --single-transaction：InnoDB 一致性快照，不锁表；失败即中止（set -e）
  mysqldump --single-transaction --routines --triggers "${db}" \
    | gzip > "${BACKUP_ROOT}/${db}-${DATE}.sql.gz"
done

echo "==> 本地保留 ${RETENTION_DAYS} 天"
find "${BACKUP_ROOT}" -maxdepth 1 -type f -name "*.sql.gz" -mtime "+${RETENTION_DAYS}" -delete

if [ -n "${REMOTE_TARGET}" ]; then
  echo "==> 同步异地（保留由远端策略决定）"
  rsync -a "${BACKUP_ROOT}/" "${REMOTE_TARGET}/"
fi

echo "==> 备份完成：${BACKUP_ROOT}（${DATE}）"
echo "!!! 每季度执行一次恢复演练：见工作区 DATABASE_BACKUP_RESTORE_RUNBOOK.md"
