# 拾穗 · 移动端（Expo / React Native）

轻量捕捉与回看客户端，复用 `packages/core` 的类型与分类常量。

## 当前能力

- 登录 / 注册（支持粘贴邀请链接或邀请码）/ 邮箱找回密码 / 服务器地址切换
- 捕捉：文字、图片（上传 + OCR）、语音（录音 + ASR）
- 时间线：下拉刷新，前台每 30 秒及回到前台自动刷新
- 检索问答：调用服务端 `/api/v1/ask`
- 昨日重温：加载当日重温，支持「留着 / 已掌握」反馈回传
- 周报概览：本周统计、主题、待办
- 私密碎片不在普通页面展示；401 自动回登录页

## 开发运行

```bash
pnpm install
EXPO_PUBLIC_API_BASE=https://grainever.huggingbe.cn pnpm --filter @grainever/mobile start
```

默认地址规则：

- 开发模式（`__DEV__`）默认 `http://127.0.0.1:8080`，可在登录页/账户弹窗中修改并保存到 AsyncStorage；
- 正式构建默认 `https://grainever.huggingbe.cn`，也可用 `EXPO_PUBLIC_API_BASE` 覆盖。

## 构建 Android 真机包

首次使用 EAS 前安装并登录：

```bash
npm install -g eas-cli
eas login
cd apps/mobile
eas init   # 首次绑定 EAS 项目，写入 projectId
```

构建内部分发 APK（使用 `eas.json` 的 `preview` 配置，内置公网 API 地址）：

```bash
eas build --platform android --profile preview
# 或 pnpm --filter @grainever/mobile build:android
```

构建完成后从 EAS 控制台或命令输出的链接下载 APK，安装到 Android 真机；若要上架正式包可用 `production` profile（App Bundle）。

不依赖 EAS 的本地构建（需 Android SDK / JDK）：

```bash
npx expo prebuild --platform android
cd android
./gradlew assembleRelease
```

## 最小链路验证清单

1. 安装 APK，首次打开默认连接 `https://grainever.huggingbe.cn`；
2. 使用已有账号登录（或粘贴邀请链接注册）；
3. 「捕捉」发送一条文字 / 图片，确认返回并出现在「时间线」；
4. 在桌面端确认同一条碎片同步出现；
5. 「重温」加载昨日重温，点击「留着」或「已掌握」，确认卡片移除并在服务端生效；
6. 「检索」提问，确认返回回答与命中碎片；
7. 切后台再回来，确认时间线自动刷新；退出登录后回到登录页。

## 未完成项

- iOS TestFlight 真机分发；
- 离线缓存与离线队列；
- 隐私空间解锁页、完整主题 / 报告页、推送通知、AI 模型配置入口。
