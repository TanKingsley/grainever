# 拾穗 · GrainEver

碎片沉淀助手：把随手丢下的语音、文字、图片、链接，交给 AI 归类沉淀，并在需要时被再次看见。

当前为桌面端优先的第一版骨架（Tauri 2 + Rust/Axum + React/TS），设计原型见 `碎片沉淀助手+·+最终形态+UI+概念/`。

## 目录结构

```
apps/desktop        桌面端：Tauri 2（Rust 宿主）+ React/TS
  src/              前端：主窗口（沉淀库）与宠物窗口（?window=pet）
  src-tauri/        Rust 壳：宠物窗口、全局快捷键、SQLite、权限
apps/server         Rust 后端：Axum + SQLx + PostgreSQL(pgvector)
  migrations/       SQL 迁移（首次启动自动执行）
  src/ai/           AI 理解抽象层 + 规则降级实现
packages/core       前后端共享类型与分类常量
docker-compose.yml  Postgres(pgvector) + MinIO 对象存储
```

## 技术栈

- 桌面壳：Tauri 2（系统 WebView，无内置 Chromium）
- 前端：React 18 + TypeScript + Vite
- 后端：Rust + Axum 0.8 + SQLx 0.8 + PostgreSQL 16 + pgvector
- 对象存储：MinIO（S3 兼容，存音频 / 图片）
- AI：国内云 API（服务端统一转发），当前先用规则版 `RuleUnderstanding` 兜底

## 部署手册

- 本地一键部署：`./scripts/local.sh up`（自动启动 PostgreSQL、MinIO、服务端并打开桌面端）
- 完整的本地 / 公网部署与日志查看说明见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

## 快速开始

前置：Rust（rustup）、Node 18+ / pnpm、Docker。

```bash
# 1. 起数据库和对象存储
PG_IMAGE=postgres:16 MINIO_IMAGE=cgr.dev/chainguard/minio:latest docker compose up -d

# 2. 配环境变量（默认值即可直接用）
cp .env.example .env

# 3. 启动后端（首次启动自动跑 migrations）
cargo run -p grainever-server
# -> http://127.0.0.1:8080/health

# 4. 安装前端依赖并启动桌面端
pnpm install
pnpm dev:desktop
```

- `Alt+Space`（macOS 上若被系统占用，改 `src-tauri/src/lib.rs` 里注册的快捷键）唤出 / 隐藏桌面宠物
- 主窗口：时间线 + 写一条碎片（回车发送），AI 归类和标签由服务端返回

## 后端接口（v1）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查 |
| GET | `/api/v1/fragments?since=` | 全量 / 增量同步（`since` 为 ISO 时间） |
| POST | `/api/v1/fragments` | 新建碎片，自动理解归类，`client_id` 幂等 |
| PATCH | `/api/v1/fragments/{id}` | 修改分类 / 主题 / 标签 / 待办完成态 |
| DELETE | `/api/v1/fragments/{id}` | 软删除 |
| GET | `/api/v1/search?q=` | 关键词检索（trigram）+ 关键词模糊匹配 |
| GET | `/api/v1/weekly` | 本周沉淀概览（周报接口雏形） |

鉴权上线前，所有请求归属到迁移 `0002` 里的开发种子用户（`DEV_USER_ID`）。

## 数据模型

- `fragments`：原始文本 `raw_text` 与整理文本 `content` 分开存，原文永远保留；`cat / topic / tags / due_label / done` 为 AI 归类结果；`client_id` 支持离线幂等写入；`deleted_at` 软删除配合 `updated_at` 做增量同步
- `fragment_embeddings`：`vector(1024)` + HNSW 索引，为语义检索预留
- `weekly_reports`：周报结果缓存
- `devices` / `users` / `otp_codes`：多端同步与登录预留

## 下一步路线

1. 鉴权（邮箱 / 手机验证码）+ 设备登记
2. 接入国内云 LLM：实现 `Understanding` 的结构化输出版本；ASR（语音转写）、视觉模型（白板 OCR）、embedding 检索
3. 桌面端：本地 SQLite 离线缓存与推送队列、WebSocket 实时同步、麦克风录音与音频上传（对象存储）
4. 桌面宠物：正式素材、右键菜单（记一条 / 语音 / 截图 OCR / 打开沉淀库）、托盘、开机自启
5. 周报定时任务与「你可能忘了」旧碎片捞回
6. 后续：Expo 移动端，复用 `packages/core`

## 发布与桌面能力（P5）

- **打包**：`pnpm build:desktop`（或 `pnpm --filter @grainever/desktop tauri build --bundles app`）产出 `target/release/bundle/macos/GrainEver.app`（约 13MB，未签名，本地可直接双击运行）
- **托盘**：菜单栏图标（左键显示主窗口，右键/菜单可「显示主窗口 / 唤出隐藏宠物 / 退出」）
- **开机自启**：侧栏底部勾选，使用 macOS LaunchAgent，自启时带 `--hidden` 参数仅驻留托盘
- **自动更新**：已接入 `tauri-plugin-updater`；发布前在 `apps/desktop/src-tauri/tauri.conf.json` 的 `plugins.updater` 填上 `pubkey` 与更新服务器 `endpoints`，并用 `tauri signer generate` 生成密钥签名构建
- **代码签名 / 公证**：正式分发需配置 Apple Developer ID（`APPLE_CERTIFICATE`、`APPLE_SIGNING_IDENTITY` 等环境变量后打包）
- **宠物联动**：主窗口收到其他端新碎片时通过 `emit('pet-action', { anim, say })` 让宠物冒泡提醒；到期待办每天提醒一次

## 移动端（P6 · Expo React Native）

目录：`apps/mobile`，复用 `packages/core` 的类型与分类常量，作为「手机端随时捕捉」入口。

```bash
pnpm install
pnpm dev:mobile   # 或 pnpm --filter @grainever/mobile start
```

- 页面：**捕捉**（文字 / 图片选择上传 OCR / 长按录音转写，像发消息一样的气泡流）、**时间线**、**检索**（调用 `/api/v1/ask`）、**周报**（本周统计 / 主题 / 待办）、**登录弹窗**（验证码登录，开发模式自动填入）
- 真机调试：把 `apps/mobile/src/api.ts` 里的 `API_BASE` 改成电脑局域网 IP（如 `http://192.168.1.10:8080`），并以 `BIND_ADDR=0.0.0.0:8080` 启动服务端
- 需要 iOS / Android 模拟器或 Expo Go 运行（当前只做了 TypeScript 类型检查，未在模拟器中实机验证）

## 测试

```bash
# 后端单元测试（分类规则 / 鉴权 JWT / 设置覆盖 / 检索词提取 / 链路解析 / 周报周一起始 ...）
cargo test -p grainever-server

# 端到端 AI 链路测试：本地起假 OpenAI 兼容服务端，校验 chat / embed / asr / vision
# 四类能力分别使用各自配置的 base + key + model（需先启动服务端 + Postgres + MinIO）
python3 scripts/e2e_mock_ai.py
```
