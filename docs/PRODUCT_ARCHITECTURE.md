# 拾穗 GrainEver · 产品能力架构

> 版本：v0.1.0（对应 git tag `v0.1.0`） · 更新日期：2026-12-21
> 定位：个人碎片沉淀助手——随手丢下的语音 / 文字 / 图片 / 链接，交给 AI 归类沉淀，并在需要时被再次看见。

---

## 1. 产品原则与核心闭环

**第一屏只保留高频三件事**：记一条、看最近、搜过去；其余入口收敛为二级。

```
采集（文字 / 语音 / 图片 / 链接 / 选中文字 / 宠物快捷输入）
        ↓ 即时加工（摘要 · 归属 · 标签 · 实体 · 待办 · 原文件存储）
沉淀（按天聚合的时间线 + 卡片 / 详情抽屉 / 主题汇总）
        ↓ 回看检索（关键词 + 语义混合检索 + AI 问答 + 长期记忆注入）
反哺（日报 / 周报 HTML 报告、多平台推送、待办提醒、旧记录回顾）
```

设计口径：
- **归属四分区互斥**：项目 / 随想 / 知识 / 待办（AI 自动判，可手动改）；**标签**是多对多内容描述，不再充当分类
- **AI 加工结果均可修改**：卡片与抽屉可改归属、转待办、删除（二次确认），原文永远保留
- **降级不阻塞**：模型未配置 / 失败时，归类走规则兜底、报告走模板 HTML、检索走关键词匹配
- **密钥只存服务端**：API Key 仅在服务端数据库保存，界面只显示掩码

---

## 2. 能力全景图

```
┌──────────────────────────── 客户端 ────────────────────────────┐
│ 桌面端（Tauri 2 + React/TS）        移动端（Expo/RN 骨架）        │
│  · 主窗口：时间线 / 待办 / 主题 / 报告 / 搜索浮窗 / 设置浮窗       │  · 捕捉页（文/图/音）
│  · 桌面宠物：Three.js 3D 鹈鹕（动画/拖动/闲逛/点击穿透/提醒/快捷输入）│  · 时间线 / 检索 / 周报 / 登录
│  · 系统集成：托盘、Alt+Space、开机自启、单实例、macOS 服务「发送至拾穗」│
│  · 本地：SQLite 缓存 + 离线写队列 outbox + Markdown 导出镜像       │
└───────────────┬──────────────────────────────┬─────────────────┘
                │ REST / WebSocket             │ REST
┌───────────────▼──────────────────────────────▼─────────────────┐
│                     Rust 后端（Axum + SQLx）                     │
│  鉴权(JWT) · 碎片 · 采集/上传/链接 · 检索问答 · 主题 · 记忆        │
│  报告(日报/周报) · 推送(飞书/钉钉/企微/邮件) · 设置 · WebSocket 同步 │
│  定时任务（按设置的「每天/每周几 + 时间」生成报告并推送）            │
└──────┬───────────────┬──────────────────┬───────────┬──────────┘
       │               │                  │           │
  PostgreSQL         MinIO(S3)        AI 服务商     推送渠道
  (业务数据)       (音频/图片原文件)   多服务商/多 Key  飞书/钉钉/企微/SMTP
```

---

## 3. 功能模块详解

### 3.1 采集能力

| 入口 | 说明 |
|---|---|
| 桌面「记一条」多模态输入 | 文字、链接（自动抓正文 + 无头 Chrome 渲染兜底 + AI 总结）、图片（上传 + 视觉 OCR）、语音（录音上传 + ASR 转写）、粘贴剪贴板；服务端统一归类加工 |
| 桌面宠物快捷输入 | 点击宠物弹出气泡：文字 / 文字中带 URL / 麦克风录音（转写回填可编辑）/ 图片附件（缩略图 + 补充说明）/ 链接附件（先插入再补充）；统一发送入库 |
| macOS 服务菜单「发送至拾穗」 | 任意应用选中文字 → 右键 → 服务 → 发送至拾穗 → 自动归类入库并冒泡提醒（Rust 运行时注册 NSApp 服务方法 + Info.plist NSServices） |
| 托盘菜单「记一条碎片」 | 显示主窗口并自动展开输入框 |
| 移动端（Expo 骨架） | 气泡式捕捉（文字 / 图片 / 录音）、时间线、检索、周报、验证码登录；仅类型检查通过，未实机验证 |

### 3.2 AI 加工链路

- **理解（入库即完成）**：对话模型输出 `summary（一句话摘要）/ cat（归属）/ topic / tags（2-4个具体标签，禁止无信息标签）/ due_label / entities（关键实体）`；规则兜底同步生成摘要与基础分类
- **媒体加工**：语音 ASR（OpenAI 兼容 `/audio/transcriptions`）、图片视觉理解（`/chat/completions` 多模态）、链接抓取（正文提取 → 无头 Chrome 渲染 JS 页面 → LLM 总结要点）
- **服务商模型**：四类能力（对话 / Embedding / ASR / 视觉）**各自独立**配置 `Base / Key / Model`，可指向不同厂商；支持「测试连接」实际调用验证；设置保存后热替换客户端无需重启
- **检索**：关键词（问句虚词剥离 + trigram/模糊匹配）+ 语义（embedding 余弦召回，存普通数组表，不依赖 pgvector）混合去重；命中原文数 + 分类过滤 + 时间范围过滤
- **问答（RAG）**：只基于命中片段编号归纳、带 `[编号]` 引用；同时注入**长期记忆**作为背景（不可作为引用依据）
- **长期记忆**：`memories` 表（偏好 / 项目 / 约定 / 事实），可手动添加、删除，或让模型从最近 80 条碎片提取；问答时最多注入 12 条
- **主题综述**：`topic_summaries` 缓存，按主题全部碎片生成 4-6 句/要点分析（关注什么 / 结论与进展 / 下一步）；无综述时展示规则汇总兜底
- **报告生成**：汇总周期数据 → 模型输出**内联样式 HTML 片段**（服务端清洗 script/style/iframe/事件属性）→ 失败时用内置模板 HTML

### 3.3 沉淀与浏览

| 页面 | 能力 |
|---|---|
| **时间线**（默认首页） | 按天聚合卡片：日期块（MM.DD + 周几）、当天条数、分类色点、最新摘要预览；**今天/昨天默认展开**，更早折叠，可单日展开或「展开全部/折叠更早」；展开后按 **9:00–24:00 均分 5 段（每段 3h）+ 0:00–9:00 兜底段** 分时段展示；支持归属筛选（侧栏分类点击）、主题筛选、素材类型筛选 |
| **碎片卡片** | 统一高度 188px；类型特征：文字（简洁）/ 语音（迷你播放器进度条 + 时长）/ 图片（缩略图条 + 角标）/ 链接（图标 + 标题 + 域名）；类型徽标；长文摘要优先；短记录紧凑；底栏标签最多 2 个、来源可截断、**归属选择器与删除按钮常驻** |
| **详情抽屉** | 点击卡片从右侧滑出 460px：媒体预览 / 总结（AI 摘要）/ 原文（可复制）/ 关键实体 / 信息（归属、主题、全部标签、时限、状态、来源、链接）/ 底部操作（归属选择器、转待办/完成、删除二次确认） |
| **待办看板** | AI 抽取的待办；勾选完成（画删除线，徽标变「已完成」）；无期限显示「待确认」；离线修改入队列 |
| **主题** | 左侧主题列表（数量、分类点、最近日期、摘要首行）；右侧汇总：构成条、概览统计（碎片/近7天/待办/天数跨度）、**主题综述**（规则兜底 + AI 生成/重新生成）、该主题待办、时间脉络（点击进抽屉）、最早起点 |
| **报告** | Tab：**日报（左）/ 周报（右）**；左侧**时间线**（按月分组、日期数字块 / 周序号 Wxx、本期徽标、生成时间）；右侧 HTML 报告渲染（自适应窗口宽度）+ AI/模板来源徽标 + 公开分享链接 `/r/{id}` + 多平台推送与结果展示 |
| **检索** | 时间线顶部搜索框回车进入（`⌘K/Ctrl+K` 唤起）；回答卡（来源徽标 + 参考长期记忆数）；命中卡片关键词高亮；归属/类型/时间范围筛选 |

### 3.4 反哺与推送

- **定时报告**：设置「报告时间」
  - 选**每天**：默认 06:00 生成**前一天的日报**（完整一天）；可选任意时间
  - 选**每周几**：到点生成**当周周报**
  - 每天/每周模式各自记录执行标记，避免重复生成 / 重复推送；打开报告页**不再自动调模型**（仅定时任务或手动按钮触发）
- **多平台推送**：飞书（interactive 卡片 + 可选签名）、钉钉（Markdown + 可选加签）、企业微信机器人（Markdown）、邮箱 SMTP（HTML 正文内嵌完整报告 + 文本兜底 + 链接，支持多收件人）
  - 每通道独立「**参与推送**」开关；「到点自动生成并推送」总开关；每通道可发「测试消息」
  - 推送消息附带公开链接 `{PUBLIC_BASE_URL}/r/{report_id}`（无需登录的完整 HTML 页面，uuid 不可枚举）
- **桌宠提醒**：其他端新碎片到达时冒泡提醒；每日一次到期待办提醒；无到期时捞一条一周前旧记录问「还记得这条吗？」；支持外部事件 `pet-action {anim, say, text}`

### 3.5 数据与存储

**PostgreSQL 表**（`apps/server/migrations`）

| 表 | 用途 |
|---|---|
| `users` / `devices` / `otp_codes` | 账户、设备、验证码（SHA-256 哈希、10 分钟过期） |
| `fragments` | 碎片主表：`raw_text`（原文）与 `content`（整理文本）分离；`summary`、`entities`、`cat`、`topic`、`tags`、`due_label`、`done`、`meta`(jsonb)、`client_id`（幂等）、软删除、`updated_at`（增量同步/乐观锁） |
| `weekly_reports` | 报告表：`period_type`（daily/weekly）+ `week_start` 唯一；`summary` jsonb 含统计、`summary`、`html`、`html_source`、`summary_source` |
| `embeddings` | 向量表（`DOUBLE PRECISION[]` + 模型名/维度），服务端计算余弦相似度 |
| `settings` | 服务端热更新配置：AI 四类 provider（base/key/model）、推送通道（webhook/secret/enabled、邮件 SMTP）、自动推送开关与时间、调度标记 |
| `memories` | 长期记忆（kind: preference/project/convention/fact） |
| `topic_summaries` | 主题综述缓存 |

**本地存储（桌面端）**
- SQLite：`fragments_cache`（离线时间线缓存，每次服务端全量刷新后重建）、`outbox`（离线写队列：create/update/delete）、`kv`
- **离线写队列**：新建 → 本地乐观碎片（「待同步」徽标）+ 队列；修改/删除同理；WebSocket 恢复 / 启动 / online 事件 / 每 15 秒补推；`client_id` 幂等
- **冲突保留**：服务端同 `client_id` 内容不同 → 保留两条（新记录换 id + `meta._conflict`）；`PATCH` 支持 `base_updated_at` 乐观锁，冲突返回 409 + 最新记录；客户端保留服务端版本并将本地修改另存为「冲突副本」，toast + 宠物提示合并
- **Markdown 导出镜像**：设置 → 存储可指定本地目录（默认 `~/Documents/拾穗随记`）、开启「新碎片自动保存为 Markdown」、一键导出全部；文件带 frontmatter，按 `时间_id.md` 命名
- **对象存储（MinIO / S3 兼容）**：音频、图片原文件；服务端代理读取 `/api/v1/files/{key}`

### 3.6 账户与同步

- 验证码登录（开发模式 `AUTH_DEV_MODE=true` 回显验证码；`AUTH_REQUIRED=false` 时回落开发账号）、HS256 JWT（30 天）、设备登记、`/api/v1/me`
- 所有碎片 / 检索 / 上传 / 报告数据按 token 用户隔离
- **WebSocket 实时同步** `GET /api/v1/ws?token=`：碎片 upsert/delete 广播，前端断线指数退避重连
- 增量同步接口 `GET /api/v1/fragments?since=`（返回含软删除的 `updated_at` 增量）

### 3.7 设置中心（居中浮窗 + 左侧 Tab）

| Tab | 内容 |
|---|---|
| AI 模型 | 左侧能力列表（对话 / Embedding / ASR / 视觉，状态圆点）+ 右侧单一表单（Base / Key 掩码 / 模型 / 测试连接）；Embedding 下可「补全历史碎片向量」；保存热生效 |
| 报告推送 | 自动推送开关 + 报告时间（每天/周一~周日 + HH:MM）；左侧通道列表（飞书/钉钉/企微/邮箱，已配置/已启用状态点）+ 右侧单一表单（webhook、签名/加签密钥掩码、启用开关、SMTP 参数）+ 发送测试消息 |
| 存储 | 随记保存位置（目录选择 / 恢复默认）、自动保存 Markdown 开关、导出全部、其他数据位置说明 |
| 外观 | 5 套主题卡片（迷你界面预览、使用中标记）：纸白松绿（默认）/ 雾蓝灰 / 暖米褐 / 夜墨（暗）/ 深蓝夜（暗） |
| 长期记忆 | 记忆列表（类型标签、删除）、手动添加、从最近碎片提取 |

### 3.8 视觉与主题系统

- 设计语言「沉积纸感」：安静克制、近中性纸底 + 单强调色 + 低饱和四类归属色
- 完整语义 token（每套主题约 35 个变量）：纸底、卡片、三级文字、分割线、勾选边框、强调色 / 浅底 / 前景色、侧栏两层底、chip 底、track 底、热力 4 阶、四类归属主色与浅底（`--cat-*`）、两级阴影
- 组件颜色不再写死：`CatChip / StratBar / 卡片底缘色条 / 色点 / 抽屉 / Icon（currentColor）` 全部走 CSS 变量；旧变量名 `--proj/--think/--know/--todo` 别名到主题变量
- 报告正文 HTML 固定纸白底独立渲染（模型生成的内联浅色样式），暗色主题下像一页纸质文档

### 3.9 桌面端系统集成（Tauri 2）

| 能力 | 实现 |
|---|---|
| 桌面宠物 | 独立透明无边框置顶窗口（240×300）；Three.js 渲染 `Pelican.glb`（4x 超采样、各向异性贴图、接触阴影）；动画 `idle/attack/dead/walk` 混合切换；单击互动/双击打盹/拖拽移动（walk + 倾斜）/随机闲逛/看向鼠标/呼吸浮动；透明区域鼠标穿透（90ms 轮询光标 + Raycaster 射线命中）；气泡内多模态输入；冒泡提醒与小提示 |
| 全局快捷键 | `Alt+Space` 显隐宠物 |
| 托盘 | 菜单：记一条碎片 / 显示主窗口 / 唤出隐藏宠物 / 退出；左键显示主窗口 |
| 开机自启 | LaunchAgent，`--hidden` 参数驻留托盘，设置侧栏可开关 |
| 单实例 | `tauri-plugin-single-instance`，重复启动聚焦已有主窗口 |
| macOS 服务 | 选中文字右键 → 服务 → 发送至拾穗（NSApp servicesProvider 注册） |
| 自动更新 | `tauri-plugin-updater` 已接入，endpoints/pubkey 待发布时配置 |
| 打包 | `pnpm build:desktop` → `GrainEver.app`（约 13MB，未签名/未公证） |

---

## 4. 技术架构

### 4.1 仓库结构

```
apps/desktop        桌面端：Tauri 2（Rust 宿主）+ React 18 + TS + Vite；Three.js 宠物；SQLite 缓存/队列
  src/              main.tsx / App.tsx / windows(MainLibrary, Pet) / components(约12个) / lib(api,db,themes…)
  src-tauri/        lib.rs（窗口/托盘/快捷键/单实例/服务/命令）· Info.plist · capabilities
apps/server         Rust 后端（Axum 0.8 + SQLx 0.8 + Tokio）
  src/routes        fragments / capture / ask / topics / memory / settings / push / auth_routes / sync
  src/ai            llm.rs（多服务商客户端 + 提示词）· classify.rs（规则兜底）
  src/              auth / storage(MinIO) / weekly(报告生成+调度) / push / models / config / state / error
  migrations/       0001 ~ 0013
apps/mobile         Expo 51 + RN 0.74 骨架（类型检查通过，未实机验证）
packages/core       前后端共享类型（Fragment / Category / CATS / API 输入类型）
scripts/            e2e_mock_ai.py（本地 mock OpenAI 兼容服务端 + 端到端断言）
assets 目录          gobkit-birds-pack / gobkit-animal013-pack（CC0 模型素材）、原型文件夹
```

### 4.2 技术栈

| 层 | 技术 |
|---|---|
| 桌面壳 | Tauri 2（系统 WebView，无内置 Chromium）；插件：sql、global-shortcut、autostart、single-instance、dialog、updater；macOS objc2 服务集成 |
| 前端 | React 18、TypeScript、Vite 5；Three.js（GLTFLoader + AnimationMixer）；@tauri-apps/api |
| 后端 | Rust（edition 2021）、Axum 0.8（ws/multipart）、Tokio、SQLx 0.8（runtime-tokio + tls-rustls）、tower-http、tracing、jsonwebtoken、sha2、hmac、base64、reqwest（rustls）、aws-sdk-s3、lettre（SMTP） |
| 数据库 | PostgreSQL 16 + pg_trgm（trigram 模糊检索；pgvector 预留未启用） |
| 对象存储 | MinIO（S3 兼容） |
| AI | OpenAI 兼容接口：chat / embeddings / audio transcriptions / vision（多模态）——可对接 DeepSeek、硅基流动、通义、豆包等 |
| 移动端 | Expo 51、React Native 0.74、expo-av、expo-image-picker、AsyncStorage |
| 工程 | pnpm workspace monorepo、Cargo workspace、Docker Compose（Postgres + MinIO） |

### 4.3 后端模块职责

| 模块 | 职责 |
|---|---|
| `auth.rs` | JWT 签发/解析、鉴权中间件（支持 Header Bearer 与 `?token=`，`AUTH_REQUIRED` 开关）、`CurrentUser` extractor |
| `routes/fragments.rs` | 碎片 CRUD、幂等创建 + 冲突保留、乐观锁更新、搜索、周概览、WebSocket 广播 |
| `routes/capture.rs` | 上传到 MinIO、文件读取、链接抓取（正文提取 / 无头 Chrome 兜底 / AI 总结）、图片 OCR、语音转写 |
| `routes/ask.rs` | `/ask` 混合检索问答、AI 状态、向量回填、报告生成/列表、公开分享页 `/r/{id}` |
| `routes/topics.rs` | 主题综述列表 / 生成缓存 |
| `routes/memory.rs` | 长期记忆 CRUD / 模型提取 |
| `routes/settings.rs` | AI 四类 provider 配置读写、测试连接、热替换 LlmClient |
| `routes/push.rs` + `push.rs` | 推送配置、测试、报告推送、自动推送（飞书/钉钉/企微/邮件） |
| `routes/auth_routes.rs` / `sync.rs` | OTP 登录 / 设备 / me；WebSocket 订阅推送 |
| `weekly.rs` | 通用报告生成（daily/weekly）、模板 HTML、LLM HTML + 清洗、定时调度器（60s tick、每天/每周几 + 时间） |
| `storage.rs` | MinIO 封装（启动建桶、put/get） |
| `ai/llm.rs` | 多 provider LlmClient、理解 / 总结 / 问答 / 主题综述 / 报告 / 记忆提取提示词、动态理解降级 |

### 4.4 后端接口总览

```
公开：
  GET  /health
  POST /api/v1/auth/request-otp      POST /api/v1/auth/verify
  GET  /r/{report_id}                公开报告 HTML 页面

需登录（或 AUTH_REQUIRED=false 时回落开发用户）：
  账户     GET /api/v1/me
  碎片     GET/POST /api/v1/fragments   PATCH/DELETE /api/v1/fragments/{id}
           GET /api/v1/search   GET /api/v1/weekly
  采集     POST /api/v1/uploads   GET /api/v1/files/{*key}
           POST /api/v1/links/fetch   POST /api/v1/ocr   POST /api/v1/transcribe
  检索     POST /api/v1/ask
  主题     GET /api/v1/topics/summaries   POST /api/v1/topics/summarize
  记忆     GET/POST /api/v1/memories   DELETE /api/v1/memories/{id}   POST /api/v1/memories/extract
  报告     GET /api/v1/reports?type=daily|weekly
           POST /api/v1/reports/generate {type,date?}
           GET /api/v1/weekly/reports   POST /api/v1/weekly/generate   POST /api/v1/weekly/reports/{id}/push
  设置     GET/PUT /api/v1/settings/ai   POST /api/v1/settings/ai/test
           GET/PUT /api/v1/settings/push   POST /api/v1/settings/push/test
           GET /api/v1/ai/status   POST /api/v1/embeddings/backfill
  同步     GET /api/v1/ws?token=
```

---

## 5. 测试与质量

- **后端单元测试**：`cargo test -p grainever-server`，29 个用例全过
  覆盖：分类规则与摘要截断、多 provider 独立性、JSON/HTML 清洗与事件属性剥离、JWT 往返与拒绝、设置覆盖与掩码、检索词剥离与余弦、链接解析/正文提取/Content-Type、报告周一起始日/模板区块/日报文案/Base URL 归一化
- **端到端测试**：`python3 scripts/e2e_mock_ai.py`（本地假 OpenAI 兼容服务端，按路径校验各自 Key 强制隔离四类服务商），25+ 项断言全过
  覆盖：四类能力激活与掩码、LLM 归类与摘要/实体入库、冲突保留两条、过期版本 409、链接解析 + AI 总结、JS 渲染页面无头浏览器兜底、主题综述生成与缓存、语义检索与 LLM 问答、长期记忆提取/注入/删除、图片 OCR、语音 ASR、推送测试（飞书/钉钉/企微 mock webhook）、周报 HTML 生成与三通道推送
- **前端**：`tsc --noEmit`、`vite build`、`cargo check -p grainever-desktop` 均通过
- **手工验证**：登录链路、JWT 用户隔离、MinIO 上传下载、公开分享页 `/r/{id}`、日报/周报生成（真实模型 html 约 8-15KB）、主题/日报/推送等

---

## 6. 当前局限与已知问题

1. **AI 真实服务商依赖用户配置**：默认未配置时归类走规则兜底、语义检索关闭；`AI_*` 可走环境变量，也可在设置页配置
2. **pgvector 未启用**：本地 Postgres 为官方镜像，向量存普通数组表服务端计算余弦；接入 pgvector 后可迁 HNSW 索引
3. **个人微信推送**：无官方接口，目前通过企业微信群机器人 / 邮箱覆盖，可再扩展 Server酱 / PushPlus
4. **邮箱 SMTP 未用真实账号自动化验证**（mock 测试覆盖了三个 webhook）
5. **验证码通道**：当前开发模式回显，短信/邮件发送服务未对接；`AUTH_REQUIRED` 默认 false
6. **离线能力范围**：离线写队列覆盖文字创建与归属/待办/删除修改；离线图片/语音/链接解析仍需联网
7. **移动端**：只通过类型检查，未在模拟器/真机验证；未接 WebSocket 实时同步
8. **自动更新 / 签名公证**：updater 插件已接入但 endpoints/pubkey 为空；`.app` 未签名公证
9. **部署**：服务端、Postgres、MinIO 目前跑在本机；`PUBLIC_BASE_URL` 默认为 127.0.0.1，推送链接上线前需改为公网地址
10. **样式层**：`styles.css` 存在多轮迭代叠加的旧规则，已有最终 token 层覆盖，但后续可进一步整体整理
11. **LLM 置信度标注 / 低置信度人工确认**、拖拽图片即存、个人微信推送等尚未实现

---

## 7. 后续路线（建议）

1. 服务端与数据上公网：部署 + HTTPS + `PUBLIC_BASE_URL` + 真实签名/公证与 updater 发布流程
2. 真实推送渠道验收：飞书/钉钉/企微/邮箱实号测试；补充 Server酱/PushPlus
3. 移动端实机验证与实时同步；移动端按需支持日报/推送
4. 向量与检索升级：启用 pgvector、混合排序调权、检索结果引文定位
5. 体验细节：LLM 置信度 + 待确认队列、长文原文编辑、标签编辑、Markdown 反向导入、图片拖入即存
6. 每套主题做一次完整视觉走查，清理 `styles.css` 历史叠加层
