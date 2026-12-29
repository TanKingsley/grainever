#!/usr/bin/env bash
# 构建拾穗移动端网页版 / PWA（输出到 apps/mobile/dist-web，部署路径 /m/）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/apps/mobile"

export EXPO_PUBLIC_API_BASE="${EXPO_PUBLIC_API_BASE:-https://grainever.huggingbe.cn}"
OUT="$ROOT/apps/mobile/dist-web"

echo "[build] 移动端网页版 API 地址: $EXPO_PUBLIC_API_BASE"
rm -rf "$OUT"
npx expo export --platform web --output-dir "$OUT"

cp web-public/sw.js "$OUT/sw.js"
cp web-public/manifest.webmanifest "$OUT/manifest.webmanifest"
mkdir -p "$OUT/icons"
sips -z 192 192 assets/icon.png --out "$OUT/icons/icon-192.png" >/dev/null
sips -z 512 512 assets/icon.png --out "$OUT/icons/icon-512.png" >/dev/null

python3 - "$OUT/index.html" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
s = p.read_text()
s = s.replace('<html lang="en">', '<html lang="zh-CN">', 1)
head = '''    <link rel="manifest" href="/m/manifest.webmanifest" />
    <link rel="apple-touch-icon" href="/m/icons/icon-192.png" />
    <meta name="theme-color" content="#2F6B5F" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="apple-mobile-web-app-title" content="拾穗" />
'''
if 'rel="manifest"' not in s:
    s = s.replace('</head>', head + '  </head>', 1)
sw = '''  <script>
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('/m/sw.js', { scope: '/m/' }).catch(function () {});
      });
    }
  </script>
</body>'''
if "serviceWorker.register('/m/sw.js'" not in s:
    s = s.replace('</body>', sw, 1)
p.write_text(s)
PY

echo "[build] 产物目录: $OUT"
ls -lh "$OUT" | head -20
