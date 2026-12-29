#!/usr/bin/env bash
# 构建 macOS 桌面端 DMG 安装包（默认内置公网服务器地址）
# 用法：
#   ./scripts/build-desktop-dmg.sh
#   VITE_API_BASE=https://your.domain ./scripts/build-desktop-dmg.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export VITE_API_BASE="${VITE_API_BASE:-https://grainever.huggingbe.cn}"

# 如本地存在 Tauri updater 签名私钥，自动生成可自动更新的产物（.app.tar.gz + .sig）
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ] && [ -f "$HOME/.tauri/grainever-updater.key" ]; then
  export TAURI_SIGNING_PRIVATE_KEY="$HOME/.tauri/grainever-updater.key"
fi
UPDATE_ARGS=()
if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  UPDATE_ARGS=(--config '{"bundle":{"createUpdaterArtifacts":true}}')
fi

echo "[build] 默认服务器地址: $VITE_API_BASE"
echo "[build] 构建桌面端 + 打包 DMG..."

# 清理上次 create-dmg 失败残留的临时读写镜像挂载（Finder 占用会导致下次 hdiutil detach EBUSY）
cleanup_stale_dmg() {
  hdiutil info 2>/dev/null | awk '
    /^image-path[[:space:]]*:/ {
      if ($0 ~ /rw\..*GrainEver.*\.dmg/) { pending = 1 } else { pending = 0 }
      next
    }
    pending && /^\/dev\/disk/ { print $1; pending = 0 }
  ' | while read -r dev; do
    [ -n "$dev" ] && hdiutil detach -force "$dev" >/dev/null 2>&1 || true
  done
  rm -f "$ROOT"/target/release/bundle/macos/rw.*.dmg "$ROOT"/apps/desktop/src-tauri/target/release/bundle/macos/rw.*.dmg 2>/dev/null || true
}

cleanup_stale_dmg

run_dmg_build() {
  pnpm --filter @grainever/desktop tauri build --bundles app,dmg "${UPDATE_ARGS[@]}"
}

if ! run_dmg_build; then
  echo "[build] 第一次打包失败，清理临时挂载与残留镜像后重试一次..."
  sleep 2
  cleanup_stale_dmg
  run_dmg_build
fi

echo "[build] 产物："
for dir in "$ROOT/target/release/bundle" "$ROOT/apps/desktop/src-tauri/target/release/bundle"; do
  [ -d "$dir" ] || continue
  find "$dir" -maxdepth 3 -type f -name '*.dmg' -print 2>/dev/null
done | while read -r f; do
  ls -lh "$f"
done
