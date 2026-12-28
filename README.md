# 拾穗 · GrainEver

个人碎片沉淀与回顾工具：把随手记下的文字、语音、图片、链接、日程、待办与日记统一收进云端，由 AI 归类、检索、问答、复盘，并在需要时被再次看见。

当前版本：`v0.1.16`。

## 核心能力

- **多端采集**：桌面端输入栏、宠物快捷输入、macOS 服务菜单、剪贴板带入、移动端捕捉、微信消息源（测试号 / 个人订阅号）。
- **AI 加工**：按用户独立配置对话 / Embedding / ASR / 视觉模型；摘要、归属、主题、标签、实体、待办提取与向量化；模型不可用时规则兜底。
- **沉淀与回顾**：时间线、统一搜索与问答、主题档案、项目与项目问答、日历日程与待办、日记、每日「昨日重温」、日报 / 周报、今日小笺。
- **隐私空间**：独立隐私密码与短期隐私令牌；私密碎片和日记不进入全局搜索 / 问答 / 报告 / 重温；日记正文与标题加密存储。
- **微信多用户绑定**：同一公众号下按粉丝 `openid` 绑定到各自拾穗账号；在「设置 → 消息源」生成一次性绑定码，用微信发送 `绑定 XXXX-XXXX` 完成绑定，发送 `解绑` 可解除。
- **导出与通知**：本地 Markdown 导出（碎片 / 日记 / 报告，可选包含私密内容）、报告 PNG / PDF、公开分享链接、飞书 / 钉钉 / 企业微信 / 邮箱推送、桌面宠物提醒。
- **邀请制账户与官网**：老用户可在账户设置中通过邮箱发送一次性邀请链接，受邀人打开网页创建账号并下载客户端；服务端内置 `/` 官网下载页与 `/invite/{token}` 注册页。
- **桌面体验**：Tauri 2 原生壳、全局快捷键、托盘、开机自启、浅色 / 深色多主题。

## 仓库结构

```text
apps/desktop        桌面端：Tauri 2 + React 18 + TypeScript + Vite；Three.js 桌面宠物
  src/              主窗口、宠物窗口、组件、样式与本地缓存 / 导出逻辑
  src-tauri/        Rust 壳：窗口、托盘、全局快捷键、宠物 NSPanel、导出与剪贴板命令
apps/server         Rust 后端：Axum 0.8 + SQLx 0.8 + PostgreSQL 16 + MinIO
  src/              路由、AI 客户端、后台加工、报告 / 调度、字段加密、对象存储
  migrations/       SQL 迁移（0001 ~ 0036，共 34 个文件，启动时自动执行）
apps/mobile         Expo 51 / React Native 轻量客户端
packages/core       前后端共享类型与分类常量
deploy/             生产 Dockerfile、Compose、Caddyfile、环境变量示例与部署说明
scripts/            本地一键部署、白名单、备份、DMG 打包、端到端 AI 测试脚本
docs/               产品架构、部署手册、发布说明
```

## 技术栈

- **桌面端**：Tauri 2、React 18、TypeScript、Vite 5、Three.js
- **移动端**：Expo 51、React Native 0.74
- **服务端**：Rust、Axum 0.8、SQLx 0.8、PostgreSQL 16（可选 `pgvector` 镜像）、MinIO / S3
- **AI**：OpenAI 兼容接口（chat / embeddings / ASR / vision），按账号保存与隔离
- **部署**：Docker / Docker Compose；公网支持内置 Caddy 或复用宿主机 Nginx + HTTPS

## 本地运行

前置：Rust（rustup）、Node 18+ / pnpm、Docker。

```bash
pnpm install
./scripts/local.sh up
```

脚本会启动 PostgreSQL、MinIO、构建并启动服务端，并尝试打开 `/Applications/GrainEver.app`。也可以手动分开启动：

```bash
docker compose up -d db minio
cargo run -p grainever-server
pnpm dev:desktop
```

开发模式下桌面端默认连接 `http://127.0.0.1:8080`，正式打包默认连接 `https://grainever.huggingbe.cn`，可在登录页或通过 `VITE_API_BASE` 覆盖。

## 公网部署

- 完整手册：[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
- 服务端镜像构建、上传、导入、重建与日志排查均在其中
- 多用户通过同一微信公众号发消息时，需要先在桌面端「设置 → 消息源」生成绑定码，再用对应微信发送 `绑定 XXXX-XXXX`

## 桌面端打包

```bash
./scripts/build-desktop-dmg.sh
```

产物位于 `target/release/bundle/dmg/`。发布与签名说明见 [docs/RELEASE.md](docs/RELEASE.md)。

## 测试

```bash
# 后端单元测试
cargo test -p grainever-server

# 桌面端类型检查
pnpm --filter @grainever/desktop typecheck

# 桌面端 Playwright 冒烟测试（自动启动 Vite，使用本机 Chrome）
pnpm test:e2e

# 端到端 AI 链路（需先启动本地服务端 + PostgreSQL + MinIO）
python3 scripts/e2e_mock_ai.py

# 检索离线评测：对比 keyword / vector / hybrid
# 先准备 JSONL 评测集（格式见 scripts/eval_retrieval_dataset.example.jsonl）
GRAINEVER_TOKEN=<登录后的 JWT> python3 scripts/eval_retrieval.py \
  --base-url http://127.0.0.1:8080 \
  --dataset scripts/eval_retrieval_dataset.example.jsonl \
  --limit 10
```

## 文档

- [产品能力架构](docs/PRODUCT_ARCHITECTURE.md)
- [部署手册](docs/DEPLOYMENT.md)
- [桌面端发布与打包](docs/RELEASE.md)
- [公网部署简要说明](deploy/README.md)
