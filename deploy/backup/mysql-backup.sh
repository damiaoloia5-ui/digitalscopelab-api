#!/usr/bin/env bash
# DigitalScopeLab —— MySQL 备份（dsl_blog + dsl_main + dsl_open；
# Phase 6.1 起 Envelope 加密落盘 *.sql.gz.dslenc）
# 建议以 cron 执行（每日）：30 3 * * * /opt/digitalscopelab/deploy/backup/mysql-backup.sh >> /var/log/dsl-mysql-backup.log 2>&1
#
# 凭据：不接收命令行参数；使用 ~/.my.cnf 或环境变量（MYSQL_PWD 等由
# mysqldump 原生支持）。禁止在生产使用 root 常驻应用账号执行本脚本以外
# 的日常运行（见 mysql-accounts.sql.example 最小权限划分）。
#
# 加密（Phase 6.1 硬性要求）：
# - DSL_KEYS_DIR 指向密钥环目录（/etc/digitalscopelab/keys，root:服务账户 0600）；
#   配置后备份产物为 <db>-<date>.sql.gz.dslenc（X25519+HKDF+ChaCha20-Poly1305 envelope），
#   密钥与备份文件物理分离，且绝不 rsync 密钥目录。
# - 未配置 DSL_KEYS_DIR 时明确降级为明文 .sql.gz 并在日志标记（生产必须配置）。
# - 异地副本同样为密文（rsync 的是 .dslenc 文件）。
set -euo pipefail
umask 077

BACKUP_ROOT="${DSL_MYSQL_BACKUP_ROOT:-/var/backups/digitalscopelab/mysql}"
DATE="$(date +%Y%m%d-%H%M)"
RETENTION_DAYS="${DSL_MYSQL_BACKUP_RETENTION_DAYS:-7}"
REMOTE_TARGET="${DSL_BACKUP_REMOTE_TARGET:-}"   # 可选：rsync 异地目标（仅密文）
KEYS_DIR="${DSL_KEYS_DIR:-}"

# Phase 6.7 审计修复（fail-closed）：生产环境未配置密钥环时禁止产生明文备份——
# 在任何 dump 产生之前非零退出。开发/测试保留显式明文降级（日志标记）。
IS_PRODUCTION_ENV="false"
if [ "${NODE_ENV:-}" = "production" ] || [ "${APP_ENV:-}" = "production" ]; then
  IS_PRODUCTION_ENV="true"
fi
if [ "${IS_PRODUCTION_ENV}" = "true" ] && [ -z "${KEYS_DIR}" ]; then
  echo "!!! ERROR: NODE_ENV/APP_ENV=production 且未配置 DSL_KEYS_DIR——拒绝产生明文备份（fail-closed）。" >&2
  echo "!!!        配置 /etc/digitalscopelab/keys 密钥环后重试；开发/测试环境请 unset NODE_ENV/APP_ENV。" >&2
  exit 1
fi

# backup-crypto 入口解析（仓库布局 / Release 工件布局）
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "${SCRIPT_DIR}/../../apps/api-server/src/scripts/backup-crypto.ts" ]; then
  SEAL_CMD=(node "${SCRIPT_DIR}/../../apps/api-server/node_modules/tsx/dist/cli.mjs" \
    "${SCRIPT_DIR}/../../apps/api-server/src/scripts/backup-crypto.ts")
elif [ -f "${SCRIPT_DIR}/../../api-server/dist/scripts/backup-crypto.js" ]; then
  SEAL_CMD=(node "${SCRIPT_DIR}/../../api-server/dist/scripts/backup-crypto.js")
else
  SEAL_CMD=()
fi

seal_file() {
  local gz="$1"
  if [ -z "${KEYS_DIR}" ]; then
    echo "!!! WARNING: DSL_KEYS_DIR 未配置——${gz} 以明文保留（生产必须配置密钥环）"
    return 0
  fi
  if [ ${#SEAL_CMD[@]} -eq 0 ]; then
    echo "!!! ERROR: 未找到 backup-crypto 入口且配置了 DSL_KEYS_DIR——中止（不留明文）" >&2
    exit 1
  fi
  "${SEAL_CMD[@]}" seal --keys "${KEYS_DIR}" --file "${gz}"
  rm -f "${gz}"
}

mkdir -p "${BACKUP_ROOT}"
# Dump into a private staging directory. Failed dump/encryption must never leave
# plaintext in the published backup set or a truncated file that looks complete.
STAGING_DIR="$(mktemp -d "${BACKUP_ROOT}/.pending.XXXXXXXX")"
cleanup() {
  find "${STAGING_DIR}" -maxdepth 1 -type f -delete
  rmdir "${STAGING_DIR}"
}
trap cleanup EXIT

read -r -a DATABASES <<< "${DSL_MYSQL_DATABASES:-dsl_blog dsl_main dsl_open}"
for db in "${DATABASES[@]}"; do
  if [[ ! "$db" =~ ^[A-Za-z0-9_]+$ ]]; then
    echo "ERROR: invalid database name" >&2
    exit 1
  fi
  echo "==> mysqldump ${db}"
  # --single-transaction：InnoDB 一致性快照，不锁表；失败即中止（set -e）
  mysqldump --single-transaction --no-tablespaces --routines --triggers "${db}" \
    | gzip > "${STAGING_DIR}/${db}-${DATE}.sql.gz"
  seal_file "${STAGING_DIR}/${db}-${DATE}.sql.gz"
  if [ -n "${KEYS_DIR}" ]; then
    mv "${STAGING_DIR}/${db}-${DATE}.sql.gz.dslenc" "${BACKUP_ROOT}/"
  else
    mv "${STAGING_DIR}/${db}-${DATE}.sql.gz" "${BACKUP_ROOT}/"
  fi
done

echo "==> 本地保留 ${RETENTION_DAYS} 天"
find "${BACKUP_ROOT}" -maxdepth 1 -type f \( -name "*.sql.gz" -o -name "*.sql.gz.dslenc" \) -mtime "+${RETENTION_DAYS}" -delete

if [ -n "${REMOTE_TARGET}" ]; then
  echo "==> 同步异地（仅密文；密钥目录绝不随备份外发）"
  rsync -a --include='*.dslenc' --exclude='*' "${BACKUP_ROOT}/" "${REMOTE_TARGET}/"
fi

echo "==> 备份完成：${BACKUP_ROOT}（${DATE}；keys=$([ -n "${KEYS_DIR}" ] && echo configured || echo MISSING-plaintext)）"
echo "!!! 每季度执行一次恢复演练：ENCRYPTED_BACKUP_RESTORE_RUNBOOK.md（decrypt → decompress → restore → integrity）"
