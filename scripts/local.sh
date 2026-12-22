#!/usr/bin/env bash
# 本机一键部署 / 管理脚本（macOS / Linux）
# 用法：./scripts/local.sh up|down|restart|status|logs [server|desktop|db|minio]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

LOG_DIR="$ROOT/logs"
SERVER_LOG="$LOG_DIR/server.log"
SERVER_PID="$LOG_DIR/server.pid"
DESKTOP_OUT="$LOG_DIR/desktop.stdout.log"
DESKTOP_ERR="$LOG_DIR/desktop.stderr.log"
SERVER_URL="http://127.0.0.1:8080"
MINIO_HEALTH="http://127.0.0.1:19000/minio/health/live"
mkdir -p "$LOG_DIR"

COMPOSE=(docker compose)

say() { printf '\033[1;36m[local]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[local]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[local]\033[0m %s\n' "$*" >&2; exit 1; }

require_docker() {
  command -v docker >/dev/null 2>&1 || fail "未找到 docker，请先安装 Docker Desktop / Docker Engine"
  "${COMPOSE[@]}" version >/dev/null 2>&1 || fail "未找到 docker compose 插件"
  docker info >/dev/null 2>&1 || fail "Docker 未启动，请先启动 Docker Desktop 或 docker 服务"
}

start_infra() {
  # 容器已存在时直接 start，避免配置变更触发重新拉取/重建镜像
  if [ -n "$("${COMPOSE[@]}" ps -aq db 2>/dev/null || true)" ]; then
    say "启动已有 PostgreSQL 与 MinIO 容器…"
    "${COMPOSE[@]}" start db minio >/dev/null
  else
    say "首次启动 PostgreSQL 与 MinIO 容器…"
    "${COMPOSE[@]}" up -d db minio
  fi
  say "等待 PostgreSQL 就绪…"
  for _ in $(seq 1 30); do
    if "${COMPOSE[@]}" exec -T db pg_isready -U grainever -d grainever >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  say "等待 MinIO 就绪…"
  for _ in $(seq 1 20); do
    if curl -fsS "$MINIO_HEALTH" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
}

server_pid_running() {
  [ -f "$SERVER_PID" ] || return 1
  local pid
  pid="$(cat "$SERVER_PID" 2>/dev/null || true)"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

port_listener_pid() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -tiTCP:8080 -sTCP:LISTEN 2>/dev/null | head -n 1 || true
  fi
}

start_server() {
  if [ -f "$SERVER_PID" ] && server_pid_running; then
    say "服务端已在运行（PID $(cat "$SERVER_PID")）"
    return
  fi
  if curl -fsS "$SERVER_URL/health" >/dev/null 2>&1; then
    local ext_pid
    ext_pid="$(port_listener_pid || true)"
    warn "检测到 8080 已有服务端在运行（PID ${ext_pid:-未知}），直接复用"
    warn "该进程不是本脚本启动的，down 不会停止它；需要统一管理可先手动结束再执行 restart"
    return
  fi
  say "构建服务端…"
  cargo build -p grainever-server
  say "启动服务端，日志写入 $SERVER_LOG"
  nohup target/debug/grainever-server >>"$SERVER_LOG" 2>&1 &
  echo $! >"$SERVER_PID"
  for _ in $(seq 1 30); do
    if curl -fsS "$SERVER_URL/health" >/dev/null 2>&1; then
      say "服务端已就绪：$SERVER_URL"
      return
    fi
    if ! server_pid_running; then
      break
    fi
    sleep 1
  done
  warn "服务端启动失败，最近日志："
  tail -n 40 "$SERVER_LOG" 2>/dev/null || true
  rm -f "$SERVER_PID"
  exit 1
}

stop_server() {
  if [ -f "$SERVER_PID" ] && server_pid_running; then
    local pid
    pid="$(cat "$SERVER_PID")"
    say "停止服务端（PID $pid）…"
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 15); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.3
    done
    if kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
    fi
  else
    say "没有本脚本记录的服务端进程在运行"
  fi
  rm -f "$SERVER_PID"
}

open_desktop() {
  if [ ! -d "/Applications/GrainEver.app" ]; then
    warn "未找到 /Applications/GrainEver.app，跳过自动打开桌面端"
    return
  fi
  if pgrep -f "/Applications/GrainEver.app/Contents/MacOS/grainever-desktop" >/dev/null 2>&1; then
    say "桌面端已在运行（如需捕获桌面端日志，退出后重新执行 ./scripts/local.sh up）"
    return
  fi
  say "启动桌面端（日志：$DESKTOP_ERR）"
  open -a "/Applications/GrainEver.app" --stdout "$DESKTOP_OUT" --stderr "$DESKTOP_ERR" || \
    warn "桌面端启动失败，可手动打开 GrainEver.app"
}

cmd_up() {
  require_docker
  start_infra
  start_server
  open_desktop
  say "本地部署完成。查看日志：./scripts/local.sh logs server"
}

cmd_down() {
  stop_server
  require_docker
  say "停止数据库与对象存储容器（保留数据卷）…"
  "${COMPOSE[@]}" stop db minio
  say "已停止。数据仍保留在 Docker volume 中"
}

cmd_restart() {
  stop_server
  require_docker
  start_infra
  start_server
}

cmd_status() {
  echo "服务端健康检查：$(curl -fsS "$SERVER_URL/health" >/dev/null 2>&1 && echo '正常 ' || echo '不可用 ')$SERVER_URL"
  if [ -f "$SERVER_PID" ] && server_pid_running; then
    echo "服务端 PID：$(cat "$SERVER_PID")（logs/server.log）"
  else
    echo "服务端 PID：未由本脚本启动"
  fi
  require_docker
  "${COMPOSE[@]}" ps
}

cmd_logs() {
  local target="${1:-server}"
  case "$target" in
    server)
      [ -f "$SERVER_LOG" ] || fail "还没有日志：$SERVER_LOG（先用 ./scripts/local.sh up 启动）"
      tail -n 200 -f "$SERVER_LOG"
      ;;
    desktop)
      if [ -f "$DESKTOP_ERR" ]; then
        tail -n 200 -f "$DESKTOP_ERR"
      else
        fail "还没有桌面端日志：$DESKTOP_ERR（通过 ./scripts/local.sh up 启动桌面端后生成）"
      fi
      ;;
    db)
      require_docker
      "${COMPOSE[@]}" logs -f --tail=200 db
      ;;
    minio)
      require_docker
      "${COMPOSE[@]}" logs -f --tail=200 minio
      ;;
    *)
      echo "用法：./scripts/local.sh logs [server|desktop|db|minio]" >&2
      exit 1
      ;;
  esac
}

case "${1:-up}" in
  up) cmd_up ;;
  down) cmd_down ;;
  restart) cmd_restart ;;
  status) cmd_status ;;
  logs) shift; cmd_logs "${1:-server}" ;;
  -h|--help|help)
    cat <<'USAGE'
用法：./scripts/local.sh <命令>
  up              一键启动 PostgreSQL、MinIO、服务端并打开桌面端
  down            停止服务端和容器（保留数据）
  restart         重启服务端和容器
  status          查看健康状态、PID 与容器状态
  logs [目标]     查看日志：server（默认）/ desktop / db / minio
USAGE
    ;;
  *) fail "未知命令：$1（可用：up|down|restart|status|logs）" ;;
esac
