# 拾穗 GrainEver · 产品能力架构

> 版本：v0.1.27 随记 Markdown 渲染与原文大浮窗编辑、自建 Embedding/Rerank 与项目 RAG、pgvector 默认启用、隐私内容值判定与页内提示 · 更新日期：2026-12-31
> 定位：个人碎片沉淀助手——随手丢下的语音 / 文字 / 图片 / 链接 / 微信消息统一进入云端碎片库，由 AI 归类沉淀，并在需要时被再次看见。

---

## 1. 产品原则与核心闭环

**第一屏只保留高频三件事**：记一条、看最近、搜过去；其余入口收敛为二级。

```
采集（文字 / 语音 / 图片 / 链接 / 微信消息源 / 剪贴板 / 宠物快捷输入）
        ↓ 瞬时入库（先落库返回，状态 processing）
后台加工（摘要 · 归属 · 主题 · 标签 · 实体 · 待办 · 原文件存储 · 向量）
        ↓
沉淀（期刊式时间线 / 详情抽屉与编辑 / 隐私空间 / 主题目录 / 待办看板 / 重温）
        ↓ 回看检索（关键词 + 语义混合检索 + AI 问答 + 长期记忆注入）
反哺（结构化日报 / 周报 · 报告页 · PNG/PDF 导出 · 报告计划与多平台推送 · 重温提醒）
```

设计口径：
- **云端中心 + 多端入口**：服务器是唯一数据与调度中心；桌面端、移动端、微信消息源、外部推送共用同一账号体系
- **归属四分区互斥**：项目 / 随想 / 知识 / 待办；标签为多对多描述；AI 结果可手动修改
- **降级不阻塞**：模型未配置 / 失败时，归类走规则兜底、主题综述走规则摘要、报告走规则摘要 + 模板 HTML、检索走关键词匹配
- **AI 模型按用户隔离**：每个用户保存自己的四类模型配置（对话 / Embedding / ASR / 视觉），同一账号多端共享，不同用户互不可见
- **私密防火墙 + 字段加密**：私密碎片不调用 AI、不向量化、不进检索/报告/推送/重温，数据库中的正文/摘要/元数据使用 AES-256-GCM 字段加密
- **账号安全**：公开注册需服务端白名单且仅支持邮箱；登录支持用户名 / 邮箱 / 手机号 + 密码；验证码只用于找回密码；登录失败与验证码尝试上限 10 次
- **界面安静克制**：不做操作成功类 toast 打扰，失败才给出错误提示

---

## 2. 能力全景图

```
┌──────────────────────────── 客户端 / 入口 ────────────────────────────┐
│ 桌面端（Tauri 2 + React 18/TS + Vite）     移动端（Expo/RN 轻量客户端）   │
│  · 全屏登录/找回密码/注册（白名单）          · 全屏登录/注册/忘记密码     │
│  · 时间线 / 主题 / 待办 / 报告 / 隐私 / 检索  · 捕捉（文/图/音）/ 时间线  │
│  · 设置弹窗（AI/推送源/报告计划/消息源/存储/  · 检索 / 周统计 / 服务器配置  │
│    外观/快捷键/长期记忆）                    · 私密碎片过滤、401 回登录页   │
│  · 详情抽屉 + 编辑正文 / 隐私密码锁          · 前台/定时刷新               │
│  · 桌面宠物（Three.js 鹈鹕 + NSPanel）                                   │
│  · 本地 SQLite 缓存 + 离线写队列 + Markdown 导出（可单独导出私密）        │
└───────────────┬──────────────────────────────┬───────────────────────┘
                │ HTTPS REST / WSS             │ 微信服务号回调
┌───────────────▼──────────────────────────────▼───────────────────────┐
│                     Rust 后端（Axum + SQLx）                          │
│  鉴权 / 注册白名单 / 默认账号 / 找回密码 / 尝试次数限制                  │
│  碎片 CRUD / 字段加密 / 异步 processor / 文件鉴权 / 链接抓取             │
│  检索问答 / 主题 / 记忆 / 报告 / 重温 / 推送 / 微信消息源 / 设置 / WS     │
│  定时任务：逐用户生成重温、日报、周报与外部推送                          │
└──────┬───────────────┬──────────────────┬───────────┬───────────────┘
       │               │                  │           │
  PostgreSQL         MinIO(S3)        用户各自 AI 服务商   推送渠道
  (业务数据/密文字段) (音频/图片/头像)  按账号配置并共享     飞书/钉钉/企微/邮箱
```

---

## 3. 功能模块详解

### 3.1 采集能力

| 入口 | 说明 |
|---|---|
| 时间线底部输入栏（可折叠） | 文字、链接（抓正文 + 无头 Chrome 渲染兜底 + AI 总结）、图片、语音；附件先上传 MinIO 暂存，补充文字后一起提交；支持剪贴板自动带入、行内指令（`/todo` `/proj` `/know` `/think` `/privacy`、`#topic`）、敏感词自动私密、锁形按钮手动私密；`Enter` 发送、`Shift+Enter` 换行 |
| 宠物快捷输入 | 点击宠物弹出气泡：文字 / URL / 麦克风录音（转写回填）/ 图片附件 / 链接附件；统一发送入库，附言合并 |
| macOS 服务菜单「发送至拾穗」 | 任意应用选中文字 → 右键 → 服务 → 发送至拾穗 → 自动归类入库并冒泡提醒 |
| 托盘菜单「记一条碎片」 | 显示主窗口、切回时间线并聚焦输入栏 |
| 命令面板 | `⌘K / Ctrl+K` 打开：搜索、跳转页面、打开设置、唤出宠物 |
| 微信消息源 | 测试号（sandbox）/ 个人订阅号（subscription）回调：SHA1 验签、明文 XML 解析、幂等 `wx:{channel}:{msg_id}`、图片转存 MinIO；支持被动 XML 回复或客服消息主动回执 |
| 移动端 | 气泡式捕捉（文字 / 多图压缩与进度 / 文件先预览后发送 / 录音计时与上滑取消 / 草稿持久化）、行内指令、按天分组与分类筛选的时间线（分页加载更早）、碎片详情/编辑/删除、待办快捷新建、重温、日报/周报、检索问答（命中可点开详情、搜索历史）、日历日程、项目列表/摘要/碎片、隐私空间密码锁（新增/取消私密/删除 + 加密日记读写/草稿/AI 写作辅助）、AI 四类模型配置与测试、移动端推送、离线缓存与文字/图片/语音待同步队列、浅色/深色主题；服务器地址可配置；401 回登录页 |

### 3.2 AI 加工链路

- **按用户配置模型**：四类能力（对话 / Embedding / ASR / 视觉）的 `Base / Key / Model` 存在 `user_settings`（`ai.*` 前缀）；公网模式（`AUTH_REQUIRED=true`）不继承环境变量共享 Key，每个用户必须自行配置；本地单用户模式保留环境变量作为默认并允许用户覆盖
- **多端共享 + 缓存**：`AppState.llm_for(user_id)` 按用户读取并缓存 `LlmClient`；设置保存后热替换该用户缓存，同一账号其他设备立即可用
- **异步加工**：`POST /api/v1/fragments` 瞬时以 `status=processing` 落库并返回，后台 `processor::process_fragment` 完成媒体处理、AI 理解、向量化并广播；启动恢复卡住的 `processing` 记录
- **理解**：对话模型输出 `summary / cat / topic / tags / due_label / entities`；规则兜底同步生成摘要与基础分类
- **媒体加工**：语音 ASR、图片视觉理解、链接抓取（正文提取 → 无头 Chrome 兜底 → LLM 总结）、附言合并
- **编辑后刷新**：详情抽屉编辑正文后保留手动归属/主题，异步重新生成摘要、标签、实体并更新向量；私密碎片走本地规则不调用 AI
- **私密防火墙**：私密碎片跳过所有 AI / 网络抓取 / 向量化，只做本地规则分类；事后设为私密会清理向量、主题综述缓存、重温记录及相关历史报告
- **检索问答**：关键词（trigram/模糊匹配）+ 语义向量混合去重；问答基于命中原文编号并注入长期记忆作为背景
- **主题综述 / 报告摘要 / 重温策展**：对话模型结构化输出，失败或未配置时规则兜底

### 3.3 沉淀与浏览（v0.2 界面）

整体为 `app-shell` 三栏布局：左侧导航 224px、中间工作区自适应、右侧检视栏 280px（时间线/检索页可折叠）。

| 页面 | 能力 |
|---|---|
| **时间线**（默认首页） | 顶部标题 + 数量/同步胶囊 + 搜索胶囊 + 宠物/检视栏/头像按钮；类型筛选；按天聚合期刊行（今天/昨天默认展开，更早折叠）；悬停操作条（归属选择器 + 二次确认删除）；侧栏分类筛选、主题筛选；底部悬浮输入栏 |
| **详情抽屉** | 媒体预览 / 重温梳理 / 总结 / 原文（编辑 + 复制）/ 关键实体 / 信息 / 底部归属选择、转待办、删除二次确认；编辑支持 `⌘/Ctrl+Enter` 保存、`Esc` 取消 |
| **隐私空间（主页侧栏入口）** | 独立入口 + 数量角标；进入需验证独立隐私密码（首次引导设置，PBKDF2 哈希存 `user_settings`，离开页面/重启自动重新锁定，支持立即锁定）；可选「不登录，继续本地模式」；私密碎片不进入时间线、搜索、待办、主题、报告、推送、重温与宠物提醒；列表可打开详情或二次确认取消私密；敏感词规则与保护边界收纳在 ⓘ 悬停浮层 |
| **待办看板** | 今日 / 待确认 / 已完成三组；离线修改入队列 |
| **主题** | 主题索引 + 档案详情：统计、AI 综述卡、主题待办、时间脉络、最早起点 |
| **报告** | 日报 / 周报切换；刊物式报告页（导语、结构化摘要、动作建议、统计、构成、主题、归档号）；PNG 海报导出与 A4 PDF 导出（本地无头 Chrome）；推送与公开分享链接 `/r/{id}` |
| **检索** | 顶部搜索胶囊回车进入；回答卡 + 命中高亮卡片 + 归属/类型/时间筛选 |
| **右侧检视栏** | 主题索引、14 天热力、待办清单、记录引导；可收起 |

#### 视觉与主题系统

- 5 套主题：温润纸墨 / 雾蓝灰 / 暖米褐 / 夜墨（暗）/ 深蓝夜（暗）；`themes.ts` 生成完整 v0.2 + 兼容变量；`theme-fixes.css` 最后加载统一适配暗色与旧组件
- 样式分层：`tokens.css` → `base.css` / `shell.css` / `pages/{timeline,todo,topics,reports,settings,privacy,login}.css` → `theme-fixes.css`
- 设置包含独立「快捷键」Tab，列出全局快捷键与录入栏行内指令

### 3.4 反哺与推送

- **定时任务**（逐用户读取 `user_settings`，每 60 秒 tick）：
  - 重温：默认每日 `06:00` 生成昨日重温；周日生成上周重温（周一至周日），规则预筛 + 对话模型结构化策展（标题/摘要/要点/问题/理由/重要性）
  - 平台内报告生成：日报默认 `08:00` 生成前一天日报；周报默认周五 `17:00` 生成本周周报
  - 外部推送：与生成时间独立，日报默认 `08:30`，周报默认周五 `17:30`；到点检查报告是否存在再推送到已绑定且配置完整的通道
- **多平台推送**：飞书、钉钉、企业微信、邮箱 SMTP（每通道启用开关、测试消息；测试前自动保存当前表单）；消息附公开链接 `{PUBLIC_BASE_URL}/r/{report_id}`
- **推送配置按用户隔离**：保存在 `user_settings`（`push.*`）；邮箱推送与平台级 SMTP（找回密码）相互独立
- **桌宠提醒**：其他端新碎片到达、每日首次唤起宠物时提醒重温/到期待办/旧记录
- **微信消息源配置**：`user_settings`（`wechat.*`），每个通道绑定用户；回调地址 `/api/v1/webhooks/wechat/{channel}`

### 3.5 数据与存储

**PostgreSQL 表**（`apps/server/migrations` 0001–0036，共 34 个迁移文件；0010、0011 未使用）

| 表 | 用途 |
|---|---|
| `users` | 账户：`username` / `email` / `phone` / `display_name` / `avatar_url` / `password_hash`（PBKDF2-HMAC-SHA256） |
| `devices` | 设备登记（支持 macos/windows/linux/ios/android/web） |
| `otp_codes` | 邮箱验证码（SHA-256 哈希、10 分钟过期、用途 `purpose=login/reset`、`attempts` 最多 10 次） |
| `login_attempts` | 登录失败计数与临时锁定（连续 10 次锁定 15 分钟） |
| `registration_allowlist` | 注册白名单（仅白名单邮箱可注册） |
| `fragments` | 碎片主表：`raw_text` / `content` / `status` / `summary` / `entities` / `cat` / `topic` / `tags` / `due_label` / `done` / `meta` / `is_private` / `client_id` / `project_id` / 软删除 / `updated_at`；私密碎片敏感字段以 `enc:v1:` 密文存储 |
| `weekly_reports` | 日报 / 周报：`period_type` + `week_start` 唯一；`summary` 含结构化 digest 与模板 HTML |
| `embeddings` | 向量表（`DOUBLE PRECISION[]` + 模型名/维度），服务端余弦计算 |
| `settings` | 旧版全局设置表（AI 配置已迁移到 `user_settings`） |
| `user_settings` | 每用户配置：`ai.*` 模型配置、`push.*` 推送、`wechat.*` 消息源、`privacy_password_hash`、调度标记等 |
| `memories` | 长期记忆（preference/project/convention/fact） |
| `topic_summaries` | 主题综述缓存，`UNIQUE(user_id, topic)` |
| `daily_reviews` | 每日/每周重温记录与反馈 |
| `calendars` / `calendar_events` | 日历与日程：多日历（名称/颜色/排序）+ 事件（标题/描述/地点/起止/全天/重复规则） |
| `daily_briefings` | 每日简报（今日小笺），`content` 存 JSONB |
| `projects` | 项目：`name` / `aliases`（别名，与行内指令 `/项目名` 对应）/ `color` / `description` / `archived_at`；碎片经 `project_id` 归属项目 |
| `project_chat_messages` | 项目问答历史：`role` / `content` / `sources` / `answer_source` |
| `diaries` | 日记：按 `day` 存 `title` / `content` / `mood` / `tags` / `is_private`（私密日记正文与标题加密存储） |
| `wechat_bindings` / `wechat_bind_codes` | 微信多用户绑定：按 `openid` 绑定到账号；一次性绑定码（过期/已用/撤销） |
| `account_invites` | 邀请制账户：邀请人 / 邮箱 / `token_hash` / 过期 / 已用 / 撤销 |
| `topic_aliases` | 主题别名映射（`alias` → `canonical`），`PRIMARY KEY(user_id, alias)` |
| `push_tokens` | 移动端推送令牌（Expo Push Token，`platform` / `device_name`） |

**字段加密**：
- 算法 AES-256-GCM（`ring`），密文格式 `enc:v1:<nonce+ciphertext base64>`
- 加密字段：私密碎片的 `content`、`raw_text`、`summary`、`meta`
- **附件对象存储加密**：MinIO / S3 中的音频、图片、头像对象同样使用 AES-256-GCM 加密存储（`GENC1` 二进制格式），后端读取时透明解密；历史未加密对象会在服务启动时自动补加密
- 密钥来自 `DATA_ENCRYPTION_KEY`，未配置时由 `JWT_SECRET` 派生；**配置后不可修改**，否则已有密文字段和对象存储附件都将无法解密
- 启动时自动补加密历史明文私密碎片；API 返回 / WebSocket 广播前自动解密
- 附件仍通过登录态和文件归属校验访问，密钥丢失/变更会导致附件无法读取

**本地存储（桌面端）**：
- SQLite 缓存 + outbox 离线队列 + 乐观锁冲突副本机制
- Markdown 导出镜像：可指定目录、自动导出、导出全部；新增「同时导出私密内容」选项（默认关闭，开启后才会把私密碎片写成明文 Markdown）
- 本地设置（主题、服务器地址、导出目录、导出私密开关等）不跨端同步

**对象存储与文件鉴权**：
- MinIO / S3 兼容；key 后缀按 `{user_id}/uploads/...` 隔离
- `/api/v1/files/{key}` 校验当前用户归属，并通过 `?token=` 支持 `<img>/<audio>` 携带登录态

### 3.6 账户、登录与安全

- **全屏登录页（桌面端 / 移动端）**：
  - 首次进入且服务端 `AUTH_REQUIRED=true` 且未登录时展示；本地模式 `AUTH_REQUIRED=false` 可跳过进入
  - 支持密码登录 / 注册账号；「忘记密码？」进入邮箱验证码重置流程
  - 服务器地址可修改并做 `/health` 连通性测试；401 自动清 token 回登录页
- **登录方式**：用户名 / 邮箱 / 手机号 + 密码（`POST /api/v1/auth/password`）；默认账号支持用户名 `grainever`
- **默认账号**：服务端启动时不存在则自动创建，用户名 / 密码 / 邮箱可通过 `DEFAULT_ACCOUNT_USERNAME` / `DEFAULT_ACCOUNT_PASSWORD` / `DEFAULT_ACCOUNT_EMAIL` 配置（用户名默认 `grainever`，密码/邮箱首次部署时通过环境变量设置，未设置密码则不自动创建）；已存在账号只补绑缺失邮箱，不覆盖密码
- **注册白名单**：`POST /api/v1/auth/register` 仅支持邮箱，且必须先在 `registration_allowlist` 表加入白名单（`scripts/whitelist.sh` 或 SQL）
- **忘记密码**：`POST /api/v1/auth/password/reset/request` 发送重置验证码邮件（平台 SMTP，开发模式回显 `dev_code`）；`POST /api/v1/auth/password/reset/confirm` 校验验证码并更新密码，清零登录失败
- **尝试次数限制**：验证码错误 10 次作废；密码登录连续失败 10 次锁定目标 15 分钟
- **隐私密码**：独立于账户密码，PBKDF2 哈希存 `user_settings.privacy_password_hash`；仅用于隐私空间解锁
- **账户设置**：头像上传/移除、昵称、设置/修改密码、查看设备、退出登录、切换服务器
- **数据隔离**：碎片、主题综述、报告、记忆、重温、WS 广播、推送、微信配置、AI 模型配置均按 `user_id` 隔离
- **WebSocket** `GET /api/v1/ws?token=`：按用户过滤广播；增量同步 `GET /api/v1/fragments?since=`
- **启动安全提示**：未开启鉴权、开发验证码模式、默认 JWT/加密密钥、未配管理员/等会打印警告

### 3.7 设置中心（居中浮窗 + 左侧 Tab）

| Tab | 内容 |
|---|---|
| AI 模型 | 四类能力状态卡 + 单一编辑表单；按账号保存、同一账号多端共享；测试连接；Embedding 补全历史向量 |
| 推送源 | 飞书 / 钉钉 / 企微 / 邮箱配置；邮箱推送独立于平台找回密码 SMTP；测试消息自动保存当前表单 |
| 报告计划 | 平台内日报/周报生成时间（默认 08:00 / 周五 17:00）；外部日报/周报推送时间（默认 08:30 / 周五 17:30）；重温时间（默认 06:00）；绑定推送源与各通道启用开关 |
| 消息源 | 微信公众号测试号 / 订阅号：回调地址说明、AppID/Secret/Token/EncodingAESKey、绑定用户、保存并验证 |
| 存储 | 随记保存目录、自动保存 Markdown、**同时导出私密内容**开关、导出全部、开机自启、其他数据位置说明 |
| 外观 | 5 套主题卡片 |
| 快捷键 | 键盘快捷键（Alt+Space / ⌘K / Enter / Esc）与录入栏行内指令说明 |
| 长期记忆 | 列表、删除、手动添加、从最近碎片提取 |

### 3.8 桌面端系统集成与部署

| 能力 | 实现 |
|---|---|
| 桌面宠物 | macOS `GrainEverPetPanel`（NSPanel 子类，跨桌面/全屏置顶、canBecomeKeyWindow）；Three.js 渲染鹈鹕；像素级点击穿透、CoreGraphics 多屏坐标、唤出召回当前显示器；气泡多模态输入 |
| 全局快捷键 | `Alt+Space` 显隐/召回宠物；`⌘K / Ctrl+K` 命令面板 |
| 托盘 / 自启 / 单实例 | 托盘菜单、设置内开关开机自启（`--hidden` 驻留）、单实例聚焦主窗口 |
| macOS 服务 | 选中文字 → 右键服务 → 发送至拾穗 |
| 本地命令 | `write_note_markdown`、`default_storage_dir`、`save_png_file`、`export_report_pdf`、`pet_cursor_local`、`read_clipboard_text`、`set_pet_editing` 等 |
| 部署形态 | **本地**：`./scripts/local.sh up` 一键启动 PostgreSQL、MinIO、服务端并打开桌面端；**公网**：[deploy/](../deploy/) 提供 `server.Dockerfile`、`docker-compose.prod.yml`（server/db/minio/caddy）、`Caddyfile`、`.env.prod.example`、`scripts/backup-prod.sh`（含 env/密钥备份）、`scripts/whitelist.sh`；完整手册见 [docs/DEPLOYMENT.md](DEPLOYMENT.md) |

### 3.9 移动端现状

- Expo 51 / React Native 0.74，已补 `index.js`、`metro.config.js`（pnpm monorepo）与 `@babel/runtime`，Android Hermes bundle 与 Web export 均通过；已通过 EAS 构建 Android APK（官网提供下载）
- 已支持：可配置服务器地址、全屏登录页（密码/注册/邀请码/忘记密码）、401 回登录、附件 token 鉴权、回到前台与 30 秒轮询刷新
- 捕捉：草稿持久化、键盘避让、图片与文件先预览再发送（通用文件为 `file` 类型，保留文件名/MIME/大小并可下载）、录音计时与上滑取消、行内指令（`/todo` `/proj` `/know` `/think` `/项目名` `#主题` `/privacy`）实时提示
- 浏览：时间线按天分组、分类筛选与按月份跳转、待同步条目入列表、左滑删除、`before` 游标分页加载更早；碎片详情与编辑（正文/分类/主题/标签/截止说明/所属项目/待办截止日期时间）、二次确认删除、图片全屏、语音进度播放（全局单播）；待办快捷新建与勾选、重温反馈、日报/周报查看与生成（历史报告期、下拉刷新、来源点击进详情）、检索问答（命中可点开详情、本地搜索历史）
- 隐私与离线：隐私空间密码锁（设置/解锁/锁定/新增私密/取消私密/删除 + 日记按日编辑/保存/删除/显式生成草稿与 AI 写作辅助，隐私令牌仅内存保存）、普通碎片本地缓存、文字/图片/语音离线待同步队列（联网幂等补推，离线期间 15 秒探测恢复，登出/切服/未登录启动自动清理防串号）
- 日历与项目：顶部「日历」提供月历网格与日程列表双视图、新建/删除；顶部「项目」支持项目新建/编辑/归档/恢复、项目摘要、项目内碎片与项目问答
- 移动端推送：账户弹窗开启后注册 Expo Push Token；服务端 `push_tokens` 表 + Expo Push API，日报/周报自动推送时一并发到已绑定设备
- 外观：跟随系统 / 浅色 / 深色主题，本地持久化，全屏登录页与账户弹窗均可切换
- AI 配置：账户弹窗进入四类能力（对话 / Embedding / ASR / 视觉）配置页，支持 Base / Key / 模型编辑、逐项测试与保存后热更新
- 外部准备：除 iOS TestFlight（需 Apple 证书）外，移动端功能已补齐；推送正式可用需在 EAS 配置 FCM/APNs 凭据并部署迁移 0036

---

## 4. 技术架构

### 4.1 仓库结构

```
apps/desktop        桌面端：Tauri 2（Rust 宿主）+ React 18 + TS + Vite；Three.js 宠物；SQLite 缓存/队列
  src/
    windows/        MainLibrary.tsx / Pet.tsx
    components/     ui / Composer / CaptureBar / CommandPalette / ReportPoster / AuthModal / LoginPage /
                    SettingsView / FragmentDrawer / TopicsView / PrivacyView / Icon
    lib/            api / db / offline / themes / notesStorage / commands / clipboard
    styles/         tokens.css · base.css · shell.css · pages/{timeline,todo,topics,reports,settings,privacy,login}.css · theme-fixes.css
  src-tauri/        lib.rs（窗口/托盘/快捷键/单实例/macOS 服务/宠物 NSPanel/导出/剪贴板命令）· Info.plist · capabilities
apps/server         Rust 后端（Axum 0.8 + SQLx 0.8 + Tokio）
  src/routes        fragments / capture / ask / topics / memory / settings / push / auth_routes / sync / review /
                    wechat_mp / calendar / projects / diaries / invites / briefing / site
  src/ai            llm.rs（多服务商客户端 + 提示词）· classify.rs（规则兜底）
  src/              auth / crypto(AES-GCM 字段加密) / notify(SMTP 验证码) / processor / storage(MinIO) /
                    weekly(报告+调度) / push / models / config / state / error
  migrations/       0001 ~ 0036（共 34 个，0010/0011 未使用）
apps/mobile         Expo 51 + RN 0.74 轻量客户端（index.js · metro.config.js）
packages/core       前后端共享 TypeScript 类型（Fragment / Category / CATS / API 输入类型）
deploy/             生产 Dockerfile / docker-compose.prod.yml / Caddyfile / .env.prod.example / README.md
scripts/            local.sh（本地一键部署）· whitelist.sh（注册白名单）· backup-prod.sh（备份）· e2e_mock_ai.py
docs/               PRODUCT_ARCHITECTURE.md · DEPLOYMENT.md
```

### 4.2 技术栈

| 层 | 技术 |
|---|---|
| 桌面壳 | Tauri 2；插件：sql、global-shortcut、autostart、single-instance、dialog、updater；macOS objc2（服务菜单、NSPanel、KVO 兼容）；CoreGraphics 原生坐标 |
| 前端 | React 18、TypeScript、Vite 5；Three.js；html-to-image；@tauri-apps/api |
| 后端 | Rust（edition 2021）、Axum 0.8（ws/multipart）、Tokio、SQLx 0.8（runtime-tokio + tls-rustls）、tower-http、tracing、jsonwebtoken、sha2、hmac、ring（AES-256-GCM）、sha1、base64、reqwest（rustls）、aws-sdk-s3、lettre（SMTP） |
| 数据库 | PostgreSQL 16 + pg_trgm（trigram 模糊检索）+ pgvector（默认镜像 `pgvector/pgvector:pg16` 启用 HNSW 向量索引；设 `PG_IMAGE=postgres:16` 可回退数组余弦） |
| 对象存储 | MinIO（S3 兼容） |
| AI | OpenAI 兼容接口：chat / embeddings / audio transcriptions / vision；每个用户独立配置 |
| 移动端 | Expo 51、React Native 0.74、expo-av、expo-image-picker、AsyncStorage；生产 APK 通过 EAS 构建 |
| 部署 | Docker Compose（本地 db+minio；生产 db+minio+server+caddy HTTPS）；Caddy 自动证书 |
| 工程 | pnpm workspace monorepo、Cargo workspace |

### 4.3 后端模块职责

| 模块 | 职责 |
|---|---|
| `auth.rs` | JWT 签发/解析、鉴权中间件（Bearer Header 与 `?token=`、`AUTH_REQUIRED` 开关）、`CurrentUser` extractor |
| `routes/fragments.rs` | 碎片 CRUD、瞬时创建、幂等/冲突保留、乐观锁更新、正文编辑、敏感词检测、字段加解密、搜索、WebSocket 广播 |
| `crypto.rs` | AES-256-GCM 字段加密/解密、历史私密碎片补加密 |
| `notify.rs` | 平台 SMTP 发送验证码邮件（找回密码；开发模式不发送仅回显） |
| `processor.rs` | 后台异步加工：ASR / 视觉 / 链接总结 / AI 理解 / 向量写入 / 私密跳过 / 编辑后摘要刷新 / 失败状态 |
| `routes/capture.rs` | 上传、文件读取（含归属校验）、链接抓取、图片 OCR、语音转写（按当前用户模型） |
| `routes/ask.rs` | 混合检索问答、AI 状态（按用户）、向量回填、公开分享页 `/r/{id}` |
| `routes/topics.rs` / `memory.rs` | 主题综述；长期记忆 CRUD / 模型提取 |
| `routes/settings.rs` | 按用户 AI 四类 provider 读写/测试/热更新（`user_settings.ai.*`） |
| `routes/push.rs` + `push.rs` | 按用户推送配置、测试、报告推送、自动推送；邮箱推送独立配置 |
| `routes/auth_routes.rs` | 密码登录（用户名/邮箱/手机号）、白名单邮箱注册、找回密码及验证码、默认账号初始化、登录失败锁定、设备登记、`/me`、资料/密码修改 |
| `routes/review.rs` | 每日/每周重温生成（规则预筛 + LLM 策展）、反馈、公开记录打开 |
| `routes/wechat_mp.rs` | 微信服务号 webhook 验签/解析/入库/回复、消息源配置 |
| `routes/sync.rs` | WebSocket 按用户订阅广播 |
| `routes/calendar.rs` | 日历与日程：多日历（名称/颜色/排序）与事件 CRUD |
| `routes/projects.rs` | 项目 CRUD/归档/恢复、项目摘要、项目问答历史列表与清空（问答发起走 `/ask` 的 `project_id`） |
| `routes/diaries.rs` | 日记按日读写/删除、草稿生成、AI 写作辅助（`/diary-assist`） |
| `routes/invites.rs` | 邀请制账户：生成/列出/撤销邀请，公开令牌校验 `/api/v1/auth/invite/{token}` |
| `routes/briefing.rs` | 每日简报（今日小笺）生成与读取 |
| `routes/site.rs` | 内置官网：首页 `/`（下载页）、邀请注册页 `/invite/{token}`、`/site.css` |
| `weekly.rs` | 报告生成（daily/weekly）、结构化 digest、模板 HTML、逐用户 60s 调度（生成/推送/重温） |
| `storage.rs` | MinIO 封装（启动建桶、put/get） |
| `ai/llm.rs` | 多 provider LlmClient、理解/总结/问答/主题综述/报告摘要/重温策展/记忆提取 |
| `config.rs` | 环境变量配置、provider 映射、默认账号/SMTP/加密密钥/CORS/鉴权配置 |

### 4.4 后端接口总览

```
公开：
  GET  /health
  GET  /api/v1/auth/status           鉴权需求 / 邮件验证码可用性 / 开发模式
  POST /api/v1/auth/password         用户名 / 邮箱 / 手机号 + 密码登录
  POST /api/v1/auth/register         白名单邮箱 + 密码注册
  POST /api/v1/auth/password/reset/request   忘记密码：发送邮箱验证码
  POST /api/v1/auth/password/reset/confirm   忘记密码：校验验证码并重置
  GET/POST /api/v1/webhooks/wechat/{channel} 微信回调验签与消息接收
  GET  /api/v1/auth/invite/{token}    邀请令牌校验（邀请注册页使用）
  GET  /                              官网首页（下载页）
  GET  /invite/{token}                邀请注册页 HTML
  GET  /site.css                      官网样式
  GET  /r/{report_id}                公开报告 HTML 页面（清洗旧 HTML）

需登录（或 AUTH_REQUIRED=false 时回落开发用户）：
  账户     GET /api/v1/me             PUT /api/v1/me（昵称/头像）
           PUT /api/v1/me/password    设置/修改密码
           GET/PUT /api/v1/privacy/lock  POST /api/v1/privacy/lock/verify 隐私密码
  碎片     GET/POST /api/v1/fragments（支持 since 增量 / before 向前分页 / limit）  PATCH/DELETE /api/v1/fragments/{id}（支持 content/raw_text 编辑）
           GET /api/v1/search   GET /api/v1/weekly   POST /api/v1/fragments/{id}/open
  采集     POST /api/v1/uploads        GET /api/v1/files/{*key}（用户归属校验）
           POST /api/v1/links/fetch   POST /api/v1/ocr   POST /api/v1/transcribe
  检索     POST /api/v1/ask
  主题     GET /api/v1/topics/summaries  POST /api/v1/topics/summarize
  记忆     GET/POST /api/v1/memories   DELETE /api/v1/memories/{id}   POST /api/v1/memories/extract
  重温     GET /api/v1/review/daily    POST /api/v1/review/{id}/feedback
  报告     GET /api/v1/reports?type=daily|weekly
           POST /api/v1/reports/generate {type,date?}
           GET /api/v1/weekly/reports   POST /api/v1/weekly/generate   POST /api/v1/weekly/reports/{id}/push
  设置     GET/PUT /api/v1/settings/ai   POST /api/v1/settings/ai/test（当前用户）
           GET/PUT /api/v1/settings/push POST /api/v1/settings/push/test
           GET/PUT /api/v1/settings/wechat
           GET /api/v1/ai/status   POST /api/v1/embeddings/backfill
  日历     GET/POST /api/v1/calendars    PATCH/DELETE /api/v1/calendars/{id}
           GET/POST /api/v1/events       PATCH/DELETE /api/v1/events/{id}
  项目     GET/POST /api/v1/projects     PATCH/DELETE /api/v1/projects/{id}
           GET /api/v1/projects/{id}/summary
           GET/DELETE /api/v1/projects/{id}/chat（项目问答发起：POST /api/v1/ask 带 project_id）
  日记     GET /api/v1/diaries   GET/PUT/DELETE /api/v1/diaries/{day}
           POST /api/v1/diaries/{day}/generate-draft   POST /api/v1/diary-assist
  简报     GET /api/v1/briefing/daily
  邀请     GET/POST /api/v1/invites    DELETE /api/v1/invites/{id}
  同步     GET /api/v1/ws?token=
```

---

## 5. 测试与质量

- **后端单元测试**：`cargo test -p grainever-server`，53 个用例全过
  覆盖：分类规则与摘要截断、多 provider 独立性、JSON 清洗、HTML 围栏/事件属性剥离、JWT、PBKDF2 哈希校验、设置覆盖与掩码、检索词剥离与余弦、链接解析/正文提取、报告周期/模板/Base URL 归一化、微信验签与被动回复等
- **接口实测（curl）**：注册白名单 403 / 加入白名单注册成功；默认账号登录；私密字段加密/解密及切换私密回明文；登录失败第 10 次锁定；验证码第 10 次错误作废；找回密码 request/confirm 流程；`AUTH_REQUIRED=true` 401、CORS 白名单、非管理员/用户 AI 配置隔离与跨设备共享
- **前端**：`pnpm typecheck`（core/desktop/mobile）、`vite build`、Tauri release 打包均通过；`expo export --platform android` 成功生成 Hermes bundle
- **部署配置校验**：本地与生产 compose 通过 `docker compose config`；`scripts/local.sh up` 实测一键启动；`scripts/whitelist.sh` 实测增删查
- **手工验证**：全屏登录/退出回登录页/本地模式跳过、邮箱找回密码（开发模式）、隐私空间密码锁、详情抽屉编辑与删除二次确认、报告导出、宠物跨应用置顶、主题切换暗色适配等

---

## 6. 当前局限与已知问题

1. **公网部署未实机验证**：`server.Dockerfile` 未真正 build，生产 compose/HTTPS/域名/微信回调需在真实服务器验收
2. **真实 SMTP 投递未自动化验证**：找回密码与邮箱推送已用真实 SMTP 手工触达，但发信到达率/垃圾箱过滤依赖邮箱服务商；生产需配置 `PUBLIC_BASE_URL` 为公网 HTTPS 地址
3. **移动端功能已补齐**：具备离线缓存/队列（文字/图片/语音）、碎片编辑与项目分配、分页时间线、隐私空间密码锁与加密日记/AI 写作辅助、日历、项目、AI 模型配置、移动端推送、深色主题、待办、重温、日报/周报、搜索历史与行内指令；正式推送需配置 FCM/APNs，iOS 需 Apple 证书后 TestFlight 分发，发布前需持续真机回归
4. **Windows 桌面端已可构建、待真机验证；Linux 未适配**：已有 `scripts/build-windows.ps1` 一键出 NSIS 安装包（`cargo check` + `tauri build` 均通过，产物 `GrainEver_<version>_x64-setup.exe`）；剪贴板带入（`arboard`）、PDF 导出（Windows Chrome/Edge 路径）、`icon.ico`、开机自启（跨平台插件）均已补齐。遗留：未做代码签名（SmartScreen 提示未知发布者）、宠物窗口为普通透明置顶窗（无 macOS NSPanel 的跨全屏置顶 / 可成 key window 行为）、全局快捷键/托盘/宠物焦点等需真机回归；Linux 仍待适配
5. **发布运维**：Tauri updater endpoints/pubkey 未配置；macOS 未公证；Windows 未签名；监控告警未接入
6. **加密范围**：私密字段与 MinIO 对象存储附件均已使用 AES-256-GCM 加密（服务端透明解密；服务器运行时仍可读取原文）；`DATA_ENCRYPTION_KEY` / `JWT_SECRET` 修改会导致已有密文字段与附件不可读，需要固定并备份
7. **pgvector 默认启用**：默认数据库镜像为 `pgvector/pgvector:pg16`，服务端启动时自动建 `fragment_vec_<dim>` 表/HNSW 索引并同步历史数组向量；若数据库未装 pgvector 或无权限安装扩展，会自动回退数组余弦，详见 `deploy/README.md`
8. **短信验证码**：未接入（按需求暂缓）；邮箱验证码仅用于找回密码
9. **默认账号**：首次部署自动创建，请登录后及时修改默认密码；已存在账号不会被环境变量覆盖密码
10. **样式层**：旧 `styles.css` 仍作为基础层存在，新 `src/styles/` 覆盖；少量历史组件依赖 `theme-fixes.css` 显式修补
11. **已知暂缓**：搜狗输入法在其他应用全屏时宠物候选窗层级问题
12. **后续可选**：标签编辑、Markdown 反向导入、LLM 置信度人工确认、配额与用量统计等

---

## 7. 后续路线（建议）

1. 公网实机部署验收：镜像构建、HTTPS、域名、`PUBLIC_BASE_URL`、微信回调、SMTP 找回密码、备份恢复演练
2. 桌面端 Windows 已可构建安装包，仍需代码签名与真机回归；Linux 适配；Tauri updater 发布流程
3. 移动端配置 FCM/APNs 与证书，完成新版本 APK / TestFlight 真机回归分发
4. 发布运维：监控告警、密钥管理、定期备份校验
5. 体验深化：检索排序、主题与报告可视化、标签编辑、Markdown 导入
6. 工程整洁：逐步清理旧 `styles.css` 叠加层，补充更多端到端自动化测试
