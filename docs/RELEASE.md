# 客户端发布与打包

## macOS DMG 一键打包

当前桌面端默认服务器地址逻辑：

- `pnpm dev` / 开发模式：默认 `http://127.0.0.1:8080`
- 正式打包（`vite build`）：默认 `https://grainever.huggingbe.cn`
- 可通过环境变量 `VITE_API_BASE` 覆盖默认公网地址

执行：

```bash
./scripts/build-desktop-dmg.sh
# 或
pnpm build:desktop:dmg
```

脚本会构建前端和 Tauri 壳，并生成 `.dmg` 到：

```text
target/release/bundle/dmg/GrainEver_<version>_<arch>.dmg
```

用户打开 DMG 后把 GrainEver 拖进「应用程序」即完成安装。首次打开会直接连默认公网服务器，登录页仍可手动修改服务器地址。

发布到官网下载页：

1. 更新 `apps/server/static/index.html`（以及邀请注册成功页 `invite.html`）里的版本号和 DMG 文件名；
2. 把 DMG 上传到服务器 `/opt/GrainEver/downloads/`；
3. 确认宿主机 Nginx 已配置 `location ^~ /downloads/ { alias /opt/GrainEver/downloads/; }`；
4. 部署包含最新静态页面的服务端镜像，访问 `https://你的域名/` 验证下载链接。

自定义服务器地址打包：

```bash
VITE_API_BASE=https://your.domain ./scripts/build-desktop-dmg.sh
```

## 签名与公证（正式对外发布前）

未签名的 macOS 应用首次打开会提示「无法验证开发者」。正式发布需要：

1. Apple Developer Program 开发者账号与 Developer ID Application 证书
2. 在 Tauri 签名配置中设置签名身份（或使用 `APPLE_SIGNING_IDENTITY` 环境变量）
3. 使用 `xcrun notarytool` 公证并 staple 到 `.app` / `.dmg`
4. 配置 `tauri-plugin-updater` 的 `pubkey`、`endpoints` 和更新包签名，实现应用内自动更新

## Windows / Linux

- Windows：需先完成跨平台壳适配（宠物窗口、剪贴板、PDF Chrome 路径、快捷键、图标 `icon.ico`），再用 `--bundles nsis,msi` 打包并做代码签名
- Linux：`--bundles appimage,deb`，主要验证宠物窗口与快捷键
- 移动端：使用 Expo EAS 构建 Android APK / iOS IPA
