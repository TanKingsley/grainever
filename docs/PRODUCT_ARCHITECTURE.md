# 拾穗 GrainEver · 产品能力架构

> 版本：v0.1.3（对应 git tag `v0.1.3`，前端界面为 v0.2 科技编辑风） · 更新日期：2026-12-21
> 定位：个人碎片沉淀助手——随手丢下的语音 / 文字 / 图片 / 链接，交给 AI 归类沉淀，并在需要时被再次看见。

---

## 1. 产品原则与核心闭环

**第一屏只保留高频三件事**：记一条、看最近、搜过去；其余入口收敛为二级。

```
采集（文字 / 语音 / 图片 / 链接 / 选中文字 / 宠物快捷输入）
        ↓ 瞬时入库（先落库返回，状态 processing）
后台加工（摘要 · 归属 · 主题 · 标签 · 实体 · 待办 · 原文件存储 · 向量）
        ↓
沉淀（按天聚合的期刊式时间线 / 详情抽屉 / 主题目录 / 待办看板）
        ↓ 回看检索（关键词 + 语义混合检索 + AI 问答 + 长期记忆注入）
反哺（结构化日报 / 周报 · 刊物式报告页 · PNG/PDF 导出 · 多平台推送 · 旧记录回顾）
```

设计口径：
- **归属四分区互斥**：项目 / 随想 / 知识 / 待办（AI 自动判，可手动改）；**标签**是多对多内容描述，不再充当分类
- **AI 加工结果均可修改**：时间线行、详情抽屉可改归属、转待办、删除（二次确认），原文永远保留
- **降级不阻塞**：模型未配置 / 失败时，归类走规则兜底、主题综述走规则摘要、报告走结构化规则摘要 + 模板 HTML、检索走关键词匹配
- **密钥只存服务端**：AI API Key 仅在服务端数据库保存，界面只显示掩码
- **用户数据按账号隔离**：碎片、主题、报告、长期记忆、推送配置、账户资料均绑定 `user_id`
- **界面安静克制**：不做操作成功类 toast 打扰，失败才给出错误提示

---

## 2. 能力全景图

```
┌──────────────────────────── 客户端 ────────────────────────────┐
│ 桌面端（Tauri 2 + React 18/TS + Vite）    移动端（Expo/RN 骨架）   │
│  · 主窗口（app-shell 224 / 1fr / 280）                          │  · 捕捉页（文/图/音）
│    时间线 / 主题目录 / 待办 / 报告 / 检索 / 设置浮窗 / ⌘K 命令面板 │  · 时间线 / 检索 / 周报 / 登录
│  · 桌面宠物：Three.js 3D 鹈鹕（NSPanel 跨应用置顶 / 动画 / 拖拽 /    │
│    闲逛 / 像素级点击穿透 / 冒泡提醒 / 快捷输入）                   │
│  · 系统集成：托盘、Alt+Space、开机自启、单实例、macOS 服务         │
│  · 本地：SQLite 缓存 + 离线写队列 outbox + Markdown 导出镜像       │
└───────────────┬──────────────────────────────┬─────────────────┘
                │ REST / WebSocket             │ REST
┌───────────────▼──────────────────────────────▼─────────────────┐
│                     Rust 后端（Axum + SQLx）                     │
│  鉴权(JWT/OTP/密码) · 碎片 · 异步加工 processor · 采集/上传/链接   │
│  检索问答 · 主题 · 记忆 · 报告(结构化摘要) · 推送 · 设置 · WS 同步    │
│  定时任务（逐用户检查「每天/每周几 + 时间」生成报告并推送）         │
└──────┬───────────────┬──────────────────┬───────────┬──────────┘
       │               │                  │           │
  PostgreSQL         MinIO(S3)        AI 服务商     推送渠道
  (业务数据)       (音频/图片/头像)   多服务商/多 Key  飞书/钉钉/企微/SMTP
```

---

## 3. 功能模块详解

### 3.1 采集能力

| 入口 | 说明 |
|---|---|
| 时间线底部输入栏（可折叠） | 文字、链接（抓正文 + 无头 Chrome 渲染兜底 + AI 总结）、图片、语音；**图片 / 语音先上传到 MinIO 暂存为待发送附件**，在输入框上方展示文件信息（缩略图/文件名/时长），可补充文字后按回车或「存入」一起提交，也可不补文字直接发送；支持移除附件、折叠为轻量胶囊并记住折叠状态；不再提供剪贴板粘贴按钮与快捷键提示 |
| 桌面宠物快捷输入 | 点击宠物弹出气泡：文字 / 文字中带 URL / 麦克风录音（转写回填可编辑）/ 图片附件 / 链接附件；统一发送入库 |
| macOS 服务菜单「发送至拾穗」 | 任意应用选中文字 → 右键 → 服务 → 发送至拾穗 → 自动归类入库并冒泡提醒（Rust 运行时注册 NSApp 服务方法 + Info.plist NSServices） |
| 托盘菜单「记一条碎片」 | 显示主窗口、切回时间线并自动展开/聚焦输入栏 |
| 搜索框 / 命令面板 | 顶部搜索胶囊 `⌘K` 唤起命令面板：可跳转页面、打开设置、唤出宠物、直接检索 |
| 移动端（Expo 骨架） | 气泡式捕捉（文字 / 图片 / 录音）、时间线、检索、周报、验证码登录；仅类型检查通过，未实机验证 |

### 3.2 AI 加工链路

- **异步加工**：`POST /api/v1/fragments` 瞬时以 `status=processing` 落库并返回，WebSocket 广播后由后台 `processor::process_fragment` 完成媒体处理、AI 理解、向量化并再次广播；启动时会恢复卡住的 `processing` 记录
- **理解**：对话模型输出 `summary（一句话摘要）/ cat（归属）/ topic / tags（2-4个具体标签）/ due_label / entities（关键实体）`；规则兜底同步生成摘要与基础分类
- **媒体加工**：语音 ASR（OpenAI 兼容 `/audio/transcriptions`，支持用户附言合并）、图片视觉理解（多模态 `/chat/completions`，支持补充文字 `supplement`）、链接抓取（正文提取 → 无头 Chrome JS 渲染兜底 → LLM 总结要点）
- **服务商模型**：四类能力（对话 / Embedding / ASR / 视觉）**各自独立**配置 `Base / Key / Model`，可指向不同厂商；支持「测试连接」实际调用验证；设置保存后热替换客户端无需重启（服务端级共享配置）
- **检索**：关键词（问句虚词剥离 + trigram/模糊匹配）+ 语义（embedding 余弦召回，存 `DOUBLE PRECISION[]` 普通数组表，不依赖 pgvector）混合去重；命中原文数 + 分类过滤 + 时间范围过滤
- **问答（RAG）**：只基于命中片段编号归纳、带 `[编号]` 引用；同时注入**长期记忆**作为背景（不可作为引用依据）
- **长期记忆**：`memories` 表（偏好 / 项目 / 约定 / 事实），可手动添加、删除，或让模型从最近 80 条碎片提取；问答时最多注入 12 条
- **主题综述**：`topic_summaries` 缓存，按主题全部碎片生成 4-6 句/要点分析；支持快捷侧重点（梳理进展脉络 / 对比方案优劣 / 提炼下一步行动）；无综述时展示规则汇总兜底
- **报告生成（结构化）**：
  - 后端汇总周期数据（总数、环比、分类构成、主题、待办、旧碎片、碎片样本）→ 对话模型输出结构化 JSON `digest { lead, paragraphs[], actions[] }`，保存为 `digest_source=llm`；失败或未配置时使用规则摘要兜底
  - `summary` JSON 同时保存 `issue_no / period / total / delta / delta_label / composition / by_category / themes / todos / forgot / digest / digest_source / html / html_source`
  - 前端只渲染结构化字段，不再直接渲染模型 HTML；旧数据若有 ` ```html ` 围栏 / 模型解释段 / 危险标签，服务端 `sanitize_report_html` 在入库与公开页读取时清洗
  - 模板 HTML 仍保留给公开分享页 `/r/{id}` 与邮件推送使用

### 3.3 沉淀与浏览（v0.2 界面）

整体为 `app-shell` 三栏布局：左侧导航 224px、中间工作区自适应、右侧检视栏 280px（时间线/检索页可折叠）。

| 页面 | 能力 |
|---|---|
| **时间线**（默认首页） | 顶部标题行 `GrainEver` + 数量/同步胶囊 + 搜索胶囊 + 宠物/检视栏/头像按钮；类型筛选独立成行（带边框分段控件）；按天聚合的去框期刊行：日期头（大号日期 + 星期 + 条数 + 可折叠，箭头 hover 才显示）、时间列（分类色点 + `HH:mm`）、正文/缩略图/内联语音播放器、标签；**今天/昨天默认展开**，更早折叠；悬停显示合并式操作工具条（归属选择器 + 二次确认删除）；支持侧栏分类筛选、主题筛选、类型筛选；无横向滚动；底部悬浮输入栏可折叠 |
| **详情抽屉** | 点击行从右侧滑出：媒体预览 / 总结（AI 摘要）/ 原文（可复制）/ 关键实体 / 信息（归属、主题、标签、时限、状态、来源、链接、补充说明）/ 底部操作（归属选择器、转待办/完成、删除二次确认） |
| **待办看板** | 三组：今日（`due_label` 已确认） / 待确认（AI 发现，可「确认加入」或「仅作记录」） / 已完成（默认折叠）；离线修改入队列 |
| **主题** | 左侧干净的索引目录（`# 主题` + 条数，选中仅松绿竖线）；右侧：主题档案标题 + 元信息、标尺式「构成 / 概览」大号数据、**AI 综述微光卡**（导语/规则兜底 + 快捷提问 + 生成/重新综述）、该主题待办、按日期分组的**时间脉络**（分类色点 + 时间，去掉重复标签）、最早起点 |
| **报告** | 日报 / 周报切换；左侧档案索引（按月分组，衬线大号 `Wxx`/日期，选中松绿竖线）；右侧唯一 `.report-monograph` 刊物：刊物眉题 + 标题 + 朱砂印章、左列大号统计 + 环比说明、右列导语 + AI 综述段落 + 动作建议 + 忘记的旧碎片、底部沉积构成条 + 主题标签 + 归档号；**导出高清海报 PNG**（html-to-image + 原生保存对话框）与 **导出 A4 PDF**（本地无头 Chrome 打印）；支持多平台推送与结果展示、公开分享链接 `/r/{id}` |
| **检索** | 顶部搜索胶囊回车进入；回答卡（来源徽标 + 参考记忆数）；命中卡片关键词高亮；归属/类型/时间范围筛选；无底部输入栏 |
| **右侧检视栏** | 主题索引（`# 主题` + 数量）、14 天记录热力、待办清单（确认/完成/期限）、记录引导；可一键收起 |

#### 视觉与主题系统（v0.2）

- 设计语言「科技编辑风 + 档案刊物」：温润纸底 + 松绿主强调 + 四类低饱和归属色 + 朱砂印章
- 样式层拆分在 `src/styles/`：`tokens.css`（语义 token）→ `base.css` / `shell.css` / `pages/*.css`，在旧 `styles.css` 之后加载覆盖
- 5 套主题：**温润纸墨**（默认）/ **雾蓝灰** / **暖米褐** / **夜墨**（暗）/ **深蓝夜**（暗），约 35 个 CSS 变量；`applyTheme` 写入内联变量并同步 `color-scheme`
- 报告刊物固定纸面配色，不随暗色主题反转
- 操作成功类 toast 已全部移除

### 3.4 反哺与推送

- **定时报告**：设置「报告时间」
  - 选**每天**：默认 06:00 生成**前一天的日报**（完整一天）；可选任意时间
  - 选**每周几**：到点生成**当周周报**
  - 调度器每 60 秒 tick，**逐用户读取各自的 `user_settings`** 判断时间与执行标记，避免重复生成 / 重复推送；打开报告页不再自动调模型（仅定时任务或手动按钮触发）
- **多平台推送**：飞书（interactive 卡片 + 可选签名）、钉钉（Markdown + 可选加签）、企业微信机器人（Markdown）、邮箱 SMTP（HTML 正文 + 文本兜底 + 链接，支持多收件人）
  - 每通道独立「参与推送」开关；「到点自动生成并推送」总开关；每通道可发「测试消息」
  - 推送消息附带公开链接 `{PUBLIC_BASE_URL}/r/{report_id}`（无需登录的 HTML 页面，uuid 不可枚举；读取旧数据时同样做 HTML 清洗）
  - **推送配置按用户隔离**，保存在 `user_settings`；旧全局 `push.*` 已在迁移 `0015` 中迁移给开发账号
- **桌宠提醒**：其他端新碎片到达时冒泡提醒；每日一次到期待办提醒；无到期时捞一条一周前旧记录问「还记得这条吗？」；支持外部事件 `pet-action {anim, say, text}`

### 3.5 数据与存储

**PostgreSQL 表**（`apps/server/migrations` 0001–0015）

| 表 | 用途 |
|---|---|
| `users` | 账户：`email` / `phone` / `display_name` / `avatar_url` / `password_hash`（PBKDF2-HMAC-SHA256 加盐哈希） |
| `devices` / `otp_codes` | 设备登记；验证码（SHA-256 哈希、10 分钟过期） |
| `fragments` | 碎片主表：`raw_text`（原文）与 `content`（整理文本）分离；`status`（processing/done/failed）、`summary`、`entities`、`cat`、`topic`、`tags`、`due_label`、`done`、`meta`(jsonb)、`client_id`（幂等）、软删除、`updated_at`（增量同步/乐观锁） |
| `weekly_reports` | 报告表：`period_type`（daily/weekly）+ `week_start` 唯一；`summary` jsonb 含 `issue_no / total / delta_label / composition / themes / todos / forgot / digest / digest_source / html / html_source` 等 |
| `embeddings` | 向量表（`DOUBLE PRECISION[]` + 模型名/维度），服务端计算余弦相似度 |
| `settings` | 服务端级配置：AI 四类 provider（base/key/model）等 |
| `user_settings` | 每用户独立配置：推送通道 webhook/secret/enabled、邮件 SMTP、自动推送开关与时间、调度标记 |
| `memories` | 长期记忆（kind: preference/project/convention/fact），按 `user_id` 隔离 |
| `topic_summaries` | 主题综述缓存，`UNIQUE(user_id, topic)` |

**本地存储（桌面端）**

- SQLite：`fragments_cache`（离线时间线缓存）、`outbox`（离线写队列：create/update/delete）、`kv`
- **离线写队列**：新建 → 本地乐观碎片（「待同步」徽标）+ 队列；修改/删除同理；WebSocket 恢复 / 启动 / online 事件 / 每 15 秒补推；`client_id` 幂等
- **冲突保留**：服务端同 `client_id` 内容不同 → 保留两条（新记录换 id + `meta._conflict`）；`PATCH` 支持 `base_updated_at` 乐观锁，冲突返回 409 + 最新记录；客户端保留服务端版本并将本地修改另存为「冲突副本」，通过宠物冒泡提示
- **Markdown 导出镜像**：设置 → 存储可指定本地目录（默认 `~/Documents/拾穗随记`）、开启「新碎片自动保存为 Markdown」、一键导出全部；文件带 frontmatter，按 `时间_id.md` 命名
- **对象存储（MinIO / S3 兼容）**：音频、图片原文件、用户头像；上传 key 按 `{user_id}/uploads/{uuid}.{ext}` 隔离；服务端代理读取 `/api/v1/files/{key}`
- **报告导出**：PNG 由前端 `html-to-image` 以 2x 渲染唯一刊物节点，原生保存对话框 + Rust `save_png_file` 写盘；PDF 由前端收集样式与刊物 HTML，Rust `export_report_pdf` 调用本地无头 Chrome/Chromium 打印 A4 PDF（可通过 `CHROME_PATH` 指定）

### 3.6 账户、资料与同步

- **登录方式**
  - 验证码登录（开发模式 `AUTH_DEV_MODE=true` 回显验证码；`AUTH_REQUIRED=false` 时无 token 回落开发账号）
  - 账号 + 密码登录（`POST /api/v1/auth/password`，PBKDF2-HMAC-SHA256 校验）
  - HS256 JWT（30 天）、设备登记、`/api/v1/me`
- **账户设置**（点击右上角头像进入，开发模式下自动加载当前账号资料）
  - 头像：选择图片（≤5MB）上传到 MinIO 并保存 `avatar_url`，支持更换/移除；顶栏、主题页、报告页头像同步
  - 昵称：编辑并保存（1–32 字符）
  - 密码：首次「设置密码」直接保存；已设置后修改需校验当前密码，新密码至少 6 位
  - 查看账号、已登记设备、退出登录
- **数据隔离**
  - 碎片、主题综述、报告、长期记忆、WebSocket 事件、推送配置、账户资料全部按 `user_id` 隔离
  - AI 服务商配置（Base/Key/模型）为服务端级共享配置，不随账号变化
- **WebSocket 实时同步** `GET /api/v1/ws?token=`：碎片 upsert/delete 广播，前端断线指数退避重连
- **增量同步接口** `GET /api/v1/fragments?since=`（返回含软删除的 `updated_at` 增量）

### 3.7 设置中心（居中浮窗 + 左侧 Tab）

| Tab | 内容 |
|---|---|
| AI 模型 | 四类能力横向状态卡（对话 / Embedding / ASR / 视觉，就绪状态）+ 下方单一编辑表单（Base / Key 掩码 / 模型 / 测试连接）；Embedding 可「补全历史碎片向量」；保存热生效 |
| 报告推送 | 自动推送开关 + 报告时间（每天/周一~周日 + HH:MM）；通道列表（飞书/钉钉/企微/邮箱，启用开关 + 配置状态）+ 右侧表单（webhook、签名/加签密钥掩码、SMTP 参数）+ 发送测试消息（按当前用户 `user_settings` 生效） |
| 存储 | 随记保存位置（目录选择 / 恢复默认）、自动保存 Markdown 开关、导出全部、其他数据位置说明 |
| 外观 | 5 套主题卡片（温润纸墨 / 雾蓝灰 / 暖米褐 / 夜墨 / 深蓝夜，迷你界面预览、使用中标记） |
| 长期记忆 | 记忆列表（类型标签、删除）、手动添加、从最近碎片提取 |

### 3.8 桌面端系统集成（Tauri 2）

| 能力 | 实现 |
|---|---|
| 桌面宠物 | macOS 上把 Tauri 窗口转换为自定义 `GrainEverPetPanel`（`NSPanel` 子类，`nonactivatingPanel` + `canBecomeKeyWindow=true`），窗口 `behavior=273`（`CanJoinAllSpaces \| Stationary \| FullScreenAuxiliary`）、`level=25`、`hidesOnDeactivate=false`，可跨桌面/全屏应用浮在 VSCode 等窗口上方且可输入；Three.js 渲染 `Pelican.glb`（4x 超采样、各向异性贴图、接触阴影）；动画 `idle/attack/dead/walk`；单击互动/双击打盹/拖拽移动/随机闲逛/看向鼠标/呼吸浮动；**点击穿透采用 90ms 轮询 + WebGL 像素 alpha 检测（射线作为兜底）**，鼠标坐标由 Rust 直接读取 CoreGraphics 全局坐标并按窗口缩放换算，兼容主副屏不同分辨率/缩放；唤出时自动移动到鼠标所在显示器；显示/隐藏广播 `pet-visibility` 事件同步渲染循环；气泡内多模态输入；冒泡提醒与小提示 |
| 全局快捷键 | `Alt+Space` 显隐/召回宠物（若宠物在其他显示器，唤出时先移动到当前显示器） |
| 托盘 | 菜单：记一条碎片 / 显示主窗口 / 唤出隐藏宠物 / 退出；左键显示主窗口 |
| 开机自启 | LaunchAgent，`--hidden` 参数驻留托盘，设置侧栏可开关 |
| 单实例 | `tauri-plugin-single-instance`，重复启动聚焦已有主窗口 |
| macOS 服务 | 选中文字右键 → 服务 → 发送至拾穗（NSApp servicesProvider 注册） |
| 自动更新 | `tauri-plugin-updater` 已接入，endpoints/pubkey 待发布时配置 |
| 本地文件命令 | `write_note_markdown`、`default_storage_dir`、`save_png_file`、`export_report_pdf`、`pet_cursor_local` 等 |
| 打包 | `pnpm --filter @grainever/desktop tauri build --bundles app` → `GrainEver.app`（约 13.4MB，未签名/未公证） |

---

## 4. 技术架构

### 4.1 仓库结构

```
apps/desktop        桌面端：Tauri 2（Rust 宿主）+ React 18 + TS + Vite；Three.js 宠物；SQLite 缓存/队列
  src/
    windows/        MainLibrary.tsx / Pet.tsx
    components/     ui.tsx / Composer / CaptureBar / CommandPalette / ReportPoster / AuthModal /
                    SettingsView / FragmentDrawer / TopicsView / Icon
    lib/            api / db / offline / themes / notesStorage
    styles/         tokens.css · base.css · shell.css · pages/{timeline,todo,topics,reports,settings}.css
  src-tauri/        lib.rs（窗口/托盘/快捷键/单实例/macOS 服务/宠物 NSPanel/导出命令）· Info.plist · capabilities
apps/server         Rust 后端（Axum 0.8 + SQLx 0.8 + Tokio）
  src/routes        fragments / capture / ask / topics / memory / settings / push / auth_routes / sync
  src/ai            llm.rs（多服务商客户端 + 提示词）· classify.rs（规则兜底）
  src/              auth / processor(异步加工) / storage(MinIO) / weekly(报告生成+调度) / push / models / config / state / error
  migrations/       0001 ~ 0015
apps/mobile         Expo 51 + RN 0.74 骨架（类型检查通过，未实机验证）
packages/core       前后端共享类型（Fragment / Category / CATS / API 输入类型）
scripts/            e2e_mock_ai.py（本地 mock OpenAI 兼容服务端 + 端到端断言）
docs/               PRODUCT_ARCHITECTURE.md 等
assets 目录          gobkit-birds-pack / gobkit-animal013-pack（CC0 模型素材）
```

### 4.2 技术栈

| 层 | 技术 |
|---|---|
| 桌面壳 | Tauri 2（系统 WebView，无内置 Chromium）；插件：sql、global-shortcut、autostart、single-instance、dialog、updater；macOS objc2 运行时（服务菜单、宠物 NSPanel、窗口 KVO 兼容）；CoreGraphics 原生鼠标坐标 |
| 前端 | React 18、TypeScript、Vite 5；Three.js（GLTFLoader + AnimationMixer）；html-to-image；@tauri-apps/api |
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
| `routes/fragments.rs` | 碎片 CRUD、瞬时创建（processing）+ 派生异步加工、幂等创建 + 冲突保留、乐观锁更新、搜索、周概览、WebSocket 广播 |
| `processor.rs` | 后台异步加工：语音 ASR / 图片视觉理解 / 链接抓取总结 / 文本理解 / 附言合并 / embedding 写入 / 失败状态；启动恢复卡住的 processing 记录 |
| `routes/capture.rs` | 上传到 MinIO（按 `user_id` 分目录）、文件读取、链接抓取（正文提取 / 无头 Chrome 兜底 / AI 总结）、图片 OCR、语音转写 |
| `routes/ask.rs` | `/ask` 混合检索问答、AI 状态、向量回填、报告生成/列表、公开分享页 `/r/{id}`（读取旧 HTML 时清洗） |
| `routes/topics.rs` | 主题综述列表 / 生成缓存 |
| `routes/memory.rs` | 长期记忆 CRUD / 模型提取 |
| `routes/settings.rs` | AI 四类 provider 配置读写、测试连接、热替换 LlmClient（服务端级） |
| `routes/push.rs` + `push.rs` | 按用户读写 `user_settings` 推送配置、测试、报告推送、自动推送（飞书/钉钉/企微/邮件） |
| `routes/auth_routes.rs` | OTP / 密码登录、设备登记、`/api/v1/me`、资料修改（头像/昵称）、设置/修改密码（PBKDF2） |
| `routes/sync.rs` | WebSocket 按用户订阅广播 |
| `weekly.rs` | 通用报告生成（daily/weekly）：统计 + 结构化 `digest`（LLM JSON / 规则兜底）+ 模板 HTML；HTML 围栏/解释段清洗；逐用户 60s 调度器 |
| `storage.rs` | MinIO 封装（启动建桶、put/get） |
| `ai/llm.rs` | 多 provider LlmClient、理解 / 总结 / 问答 / 主题综述 / 报告结构化摘要 / 记忆提取提示词、动态理解降级 |

### 4.4 后端接口总览

```
公开：
  GET  /health
  POST /api/v1/auth/request-otp      POST /api/v1/auth/verify
  POST /api/v1/auth/password         账号 + 密码登录
  GET  /r/{report_id}                公开报告 HTML 页面（清洗旧 HTML）

需登录（或 AUTH_REQUIRED=false 时回落开发用户）：
  账户     GET /api/v1/me             PUT /api/v1/me（昵称/头像）
           PUT /api/v1/me/password    设置/修改密码
  碎片     GET/POST /api/v1/fragments  PATCH/DELETE /api/v1/fragments/{id}
           GET /api/v1/search   GET /api/v1/weekly
  采集     POST /api/v1/uploads        GET /api/v1/files/{*key}
           POST /api/v1/links/fetch   POST /api/v1/ocr   POST /api/v1/transcribe
  检索     POST /api/v1/ask
  主题     GET /api/v1/topics/summaries  POST /api/v1/topics/summarize
  记忆     GET/POST /api/v1/memories   DELETE /api/v1/memories/{id}   POST /api/v1/memories/extract
  报告     GET /api/v1/reports?type=daily|weekly
           POST /api/v1/reports/generate {type,date?}
           GET /api/v1/weekly/reports   POST /api/v1/weekly/generate   POST /api/v1/weekly/reports/{id}/push
  设置     GET/PUT /api/v1/settings/ai   POST /api/v1/settings/ai/test
           GET/PUT /api/v1/settings/push POST /api/v1/settings/push/test
           GET /api/v1/ai/status   POST /api/v1/embeddings/backfill
  同步     GET /api/v1/ws?token=
```

---

## 5. 测试与质量

- **后端单元测试**：`cargo test -p grainever-server`，31 个用例全过
  覆盖：分类规则与摘要截断、多 provider 独立性、JSON 清洗、HTML 围栏/解释段/事件属性剥离、JWT 往返与拒绝、密码 PBKDF2 哈希校验、设置覆盖与掩码、检索词剥离与余弦、链接解析/正文提取/Content-Type、报告周一起始日/模板区块/日报文案/Base URL 归一化
- **端到端测试**：`python3 scripts/e2e_mock_ai.py`（本地 mock OpenAI 兼容服务端，按路径校验各自 Key 强制隔离四类服务商）
  覆盖：四类能力激活与掩码、LLM 归类与摘要/实体入库、异步处理完成、冲突保留两条、过期版本 409、链接解析 + AI 总结、JS 渲染页面无头浏览器兜底、主题综述生成与缓存、语义检索与 LLM 问答、长期记忆提取/注入/删除、图片 OCR、语音 ASR、推送测试（飞书/钉钉/企微 mock webhook）、周报结构化摘要生成与三通道推送
- **前端**：`tsc --noEmit`、`vite build`、`cargo check -p grainever-desktop` 均通过
- **手工验证**：登录链路（验证码 / 密码）、头像上传/改名/改密、JWT 用户隔离、MinIO 上传下载、公开分享页 `/r/{id}`、日报/周报生成、主题/报告导出 PNG/PDF、宠物跨应用置顶与输入、多显示器坐标与点击拖拽

---

## 6. 当前局限与已知问题

1. **AI 真实服务商依赖用户配置**：默认未配置时归类走规则兜底、语义检索关闭；可在设置页配置四类能力（服务端级共享）
2. **pgvector 未启用**：本地 Postgres 为官方镜像，向量存普通数组表服务端计算余弦；接入 pgvector 后可迁 HNSW 索引
3. **个人微信推送**：无官方接口，目前通过企业微信群机器人 / 邮箱覆盖，可再扩展 Server酱 / PushPlus
4. **邮箱 SMTP 未用真实账号自动化验证**（mock 测试覆盖了三个 webhook）
5. **验证码通道**：当前开发模式回显，短信/邮件发送服务未对接；`AUTH_REQUIRED` 默认 false
6. **离线能力范围**：离线写队列覆盖文字创建与归属/待办/删除修改；离线图片/语音/链接解析仍需联网
7. **移动端**：只通过类型检查，未在模拟器/真机验证；未接 WebSocket 实时同步；新账户/密码登录/报告导出等桌面能力未同步到移动端
8. **自动更新 / 签名公证**：updater 插件已接入但 endpoints/pubkey 为空；`.app` 未签名公证
9. **部署**：服务端、Postgres、MinIO 目前跑在本机；`PUBLIC_BASE_URL` 默认为 127.0.0.1，推送链接上线前需改为公网地址
10. **样式层**：旧 `styles.css` 仍作为基础层存在，新 `src/styles/` 在其后覆盖；后续可继续清理历史规则
11. **文件访问权限**：`/api/v1/files/{key}` 目前依赖登录态与不可枚举 key，尚未做按 `user_id` 前缀的严格校验；上线前建议增加签名 URL 或归属校验
12. **LLM 置信度标注 / 低置信度人工确认**、拖拽图片即存、个人微信推送等尚未实现

---

## 7. 后续路线（建议）

1. 服务端与数据上公网：部署 + HTTPS + `PUBLIC_BASE_URL` + 真实签名/公证与 updater 发布流程；文件访问鉴权加固
2. 真实推送渠道验收：飞书/钉钉/企微/邮箱实号测试；补充 Server酱/PushPlus
3. 移动端实机验证与实时同步；对齐账户中心与结构化报告页
4. 向量与检索升级：启用 pgvector、混合排序调权、检索结果引文定位
5. 体验细节：LLM 置信度 + 待确认队列、长文原文编辑、标签编辑、Markdown 反向导入、图片拖入即存
6. 多用户深化：按用户维度配置 AI 服务商、配额与用量统计
7. 每套主题做一次完整视觉走查，清理 `styles.css` 历史叠加层
