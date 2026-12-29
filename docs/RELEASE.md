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


## 自动更新（Tauri Updater）

- 桌面端 updater 公钥配置在 `apps/desktop/src-tauri/tauri.conf.json`，更新清单地址为 `https://grainever.huggingbe.cn/downloads/updates/latest.json`。
- 本地签名私钥保存在 `~/.tauri/grainever-updater.key`（不要提交到仓库）；CI 需要在 GitHub Secrets 中配置：
  - `TAURI_SIGNING_PRIVATE_KEY`：私钥文件内容
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：私钥密码（空密码可不填）
- 配好 Secrets 后，GitHub Actions 构建会自动开启 `createUpdaterArtifacts`，产出 `.app.tar.gz` / `.sig`（macOS）和 `.exe.zip` / `.sig`（Windows）等更新产物，并生成 `latest.json` 挂到 Release。
- 把更新产物（macOS `.app.tar.gz` + `.sig`、Windows NSIS 更新包 + `.sig`、Linux AppImage + `.sig`）和 `latest.json` 上传到服务器 `/opt/GrainEver/downloads/updates/` 即可让旧客户端自动检查更新。
- 未配置签名私钥时仍会构建普通安装包，只是不会生成 updater 产物。


## GitHub Actions 触发方式

- **正式发版**：推送 `v*` tag 自动触发三平台构建，全部成功后自动创建 GitHub Release：
  ```bash
  git tag -a v0.1.26 -m "v0.1.26"
  git push origin v0.1.26
  ```
- **手动测试构建**：GitHub 仓库 → Actions → `Build Desktop Installers` → `Run workflow`，选择分支运行；产物在对应 run 的 Artifacts 中下载，不创建 Release。
- 普通 push 到 `main` 不再自动触发构建（节省 Actions 时间，尤其 macOS runner 队列）。
- 如果配置了 `TAURI_SIGNING_PRIVATE_KEY` Secret，tag 构建会同时生成 updater 产物与 `latest.json`。
