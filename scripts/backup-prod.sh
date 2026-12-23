#!/usr/bin/env bash
# 备份生产环境的 PostgreSQL 与 MinIO 数据到 backups/ 目录
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$ROOT/deploy/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-$ROOT/deploy/.env.prod}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"

echo "[backup] PostgreSQL -> $BACKUP_DIR/postgres-$STAMP.sql.gz"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T db \
  pg_dump -U grainever -d grainever | gzip > "$BACKUP_DIR/postgres-$STAMP.sql.gz"

echo "[backup] MinIO -> $BACKUP_DIR/minio-$STAMP.tar.gz"
docker run --rm \
  -v grainever_prod_miniodata:/data:ro \
  -v "$BACKUP_DIR":/backup \
  alpine:3.20 tar czf "/backup/minio-$STAMP.tar.gz" -C /data .

# 同时备份环境变量文件（含 JWT_SECRET / DATA_ENCRYPTION_KEY / 数据库密码等密钥）
if [ -f "$ENV_FILE" ]; then
  ENV_BACKUP="$BACKUP_DIR/env-$STAMP.backup"
  cp "$ENV_FILE" "$ENV_BACKUP"
  chmod 600 "$ENV_BACKUP"
  echo "[backup] 环境变量与加密密钥 -> $ENV_BACKUP（权限 600，请妥善保存）"
else
  echo "[backup] 未找到 ENV_FILE=$ENV_FILE，跳过密钥备份" >&2
fi

echo "[backup] 完成。恢复参考 deploy/README.md"
