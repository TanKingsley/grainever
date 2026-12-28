#!/usr/bin/env bash
# 构建 macOS 桌面端 DMG 安装包（默认内置公网服务器地址）
# 用法：
#   ./scripts/build-desktop-dmg.sh
#   VITE_API_BASE=https://your.domain ./scripts/build-desktop-dmg.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export VITE_API_BASE="${VITE_API_BASE:-https://grainever.huggingbe.cn}"

echo "[build] 默认服务器地址: $VITE_API_BASE"
echo "[build] 构建桌面端 + 打包 DMG..."

pnpm --filter @grainever/desktop tauri build --bundles dmg

echo "[build] 产物："
for dir in "$ROOT/target/release/bundle" "$ROOT/apps/desktop/src-tauri/target/release/bundle"; do
  [ -d "$dir" ] || continue
  find "$dir" -maxdepth 3 -type f -name '*.dmg' -print 2>/dev/null
done | while read -r f; do
  ls -lh "$f"
done
