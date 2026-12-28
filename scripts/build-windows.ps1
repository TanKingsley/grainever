# 构建 Windows 桌面端 NSIS 安装包
# 用法：在仓库根目录执行  powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1
#
# 前置（首次需一次性准备）：
#   1. Node 18+ / pnpm
#   2. Rust：https://rustup.rs 安装 MSVC 工具链（rustup default stable-x86_64-pc-windows-msvc）
#   3. Visual Studio Build Tools（勾选「使用 C++ 的桌面开发」工作负载，含 Windows SDK / MSVC）
#      https://visualstudio.microsoft.com/visual-cpp-build-tools/
#
# 产物：apps/desktop/src-tauri/target/release/bundle/nsis/GrainEver_<version>_x64-setup.exe
# 备注：未做代码签名，安装/运行时 SmartScreen 会提示「未知发布者」，属预期。

$ErrorActionPreference = "Stop"

# 切到仓库根目录（本脚本位于 scripts/ 下）
Set-Location (Split-Path -Parent $PSScriptRoot)

function Require-Cmd([string]$name) {
    if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
        throw "缺少命令 '$name'，请先安装对应的前置依赖。"
    }
}
Require-Cmd "node"
Require-Cmd "pnpm"
Require-Cmd "cargo"
Require-Cmd "rustc"

# 1. 安装前端依赖（首次；monorepo 内 desktop/mobile/core 一并安装）
if (-not (Test-Path "node_modules")) {
    Write-Host "==> 安装前端依赖（pnpm install）..."
    pnpm install
}

# 2. 图标：确认 Windows 需要的 icon.ico 已存在；若缺失可用 `pnpm tauri icon` 重新生成
$ico = "apps/desktop/src-tauri/icons/icon.ico"
if (-not (Test-Path $ico)) {
    throw "缺少 Windows 图标 $ico，请运行 `pnpm --filter @grainever/desktop tauri icon` 生成。"
}

# 3. 构建 NSIS 安装包
#    tauri build 会先执行 tauri.conf.json 的 beforeBuildCommand（pnpm build -> tsc --noEmit && vite build）
Write-Host "==> 构建 NSIS 安装包（tauri build --bundles nsis）..."
pnpm --filter @grainever/desktop tauri build --bundles nsis

$nsisDir = "apps/desktop/src-tauri/target/release/bundle/nsis"
Write-Host ""
Write-Host "完成。安装包位于：$nsisDir"
if (Test-Path $nsisDir) {
    Get-ChildItem $nsisDir -Filter *.exe | ForEach-Object { Write-Host "  -> $($_.FullName)" }
}
