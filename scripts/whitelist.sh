#!/usr/bin/env bash
# 管理注册白名单（只在服务器 / 本机数据库操作）
# 用法：
#   ./scripts/whitelist.sh list
#   ./scripts/whitelist.sh add <邮箱地址> [备注]
#   ./scripts/whitelist.sh remove <邮箱地址>
# 生产环境：USE_PROD=1 ./scripts/whitelist.sh add friend@example.com "好友"
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ "${USE_PROD:-0}" = "1" ]; then
  ENV_FILE="${ENV_FILE:-$ROOT/deploy/.env.prod}"
  [ -f "$ENV_FILE" ] || { echo "未找到 $ENV_FILE" >&2; exit 1; }
  COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$ROOT/deploy/docker-compose.prod.yml")
else
  COMPOSE=(docker compose -f "$ROOT/docker-compose.yml")
fi

psql_exec() {
  "${COMPOSE[@]}" exec -T db psql -U grainever -d grainever "$@"
}

action="${1:-list}"
case "$action" in
  list)
    psql_exec -c "SELECT target, COALESCE(note,'') AS note, created_at FROM registration_allowlist ORDER BY created_at DESC;"
    ;;
  add)
    target="${2:-}"; note="${3:-}"
    [ -n "$target" ] || { echo "用法：$0 add <邮箱地址> [备注]" >&2; exit 1; }
    psql_exec -v target="$target" -v note="$note" <<'SQL'
INSERT INTO registration_allowlist (target, note)
VALUES (lower(:'target'), :'note')
ON CONFLICT (target) DO UPDATE SET note = EXCLUDED.note;
SQL
    echo "已加入白名单：$target"
    ;;
  remove)
    target="${2:-}"
    [ -n "$target" ] || { echo "用法：$0 remove <邮箱地址>" >&2; exit 1; }
    psql_exec -v target="$target" <<'SQL'
DELETE FROM registration_allowlist WHERE lower(target) = lower(:'target');
SQL
    echo "已移除白名单：$target"
    ;;
  *)
    echo "用法：$0 list | add <账号> [备注] | remove <账号>" >&2
    exit 1
    ;;
esac
