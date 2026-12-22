# 拾穗 GrainEver 部署手册

拾穗的部署分为两种模式，代码是同一套，只是运行位置和安全配置不同：

| 模式 | 适用场景 | 需要什么 |
|---|---|---|
| **本地部署** | 只在自己电脑上用，或局域网内手机连接 | 本机 Docker（PostgreSQL + MinIO）+ 本机后端 + 桌面端 App |
| **公网部署** | 多设备任意网络访问、微信消息源回调、对外分享报告 | 云服务器 + 域名 + HTTPS 反向代理 + Docker Compose |

> 桌面端 App 本身不包含后端能力，即使是本地模式也需要运行 `grainever-server` 和数据库/对象存储。

---

## 一、本地部署

### 1. 前置条件

- macOS / Linux
- Docker Desktop 或 Docker Engine（含 `docker compose`）
- Rust（首次或代码更新后由脚本自动 `cargo build`）
- 已打包好的桌面端 `/Applications/GrainEver.app`（如果没有，先执行 `cd apps/desktop && pnpm tauri build --bundles app` 并复制到「应用程序」）

### 2. 一键启动

在仓库根目录执行：

```bash
./scripts/local.sh up
```

脚本会自动完成：

1. 启动 PostgreSQL（`localhost:15432`）和 MinIO（`localhost:19000`）
2. 等待数据库和对象存储就绪
3. 构建并后台启动 `grainever-server`（`127.0.0.1:8080`）
4. 如果存在 `/Applications/GrainEver.app`，自动打开桌面端

桌面端默认连接 `http://127.0.0.1:8080`。如果之前改过服务器地址，可在桌面端点击头像 → 登录弹窗底部「服务器 → 修改」改回该地址。

### 3. 其他命令

```bash
./scripts/local.sh status    # 查看健康检查、服务端 PID、容器状态
./scripts/local.sh logs      # 实时查看服务端日志
./scripts/local.sh logs db   # 数据库容器日志
./scripts/local.sh logs minio
./scripts/local.sh logs desktop
./scripts/local.sh restart   # 重启服务端和容器
./scripts/local.sh down      # 停止服务端和容器（保留数据卷）
```

也可以直接用 npm script：

```bash
pnpm deploy:local   # 等价于 ./scripts/local.sh up
pnpm local:status
pnpm local:logs
pnpm local:down
```

### 4. 本地模式配置

本地默认沿用 `.env` / `.env.example` 的开发配置，无需额外设置：

- `AUTH_REQUIRED=false`：单用户免登录
- `AUTH_DEV_MODE=true`：验证码直接回显，方便本机调试
- 如需测试真实邮箱验证码，在 `.env` 配置 `SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM` 并设 `AUTH_DEV_MODE=false`
- AI Key 可在桌面端「设置 → AI 模型」中填写，或复制 `.env.example` 为 `.env` 配置环境变量
- 数据位置：Docker volume `grainever_pgdata`、`grainever_miniodata`；`local.sh down` 不会删除数据

### 5. 手动方式（脚本不可用时）

```bash
# 1. 数据库与对象存储
docker compose up -d db minio

# 2. 后端
cargo run -p grainever-server

# 3. 桌面端（另开窗口）
open -a /Applications/GrainEver.app
```

---

## 二、公网部署

完整步骤见 [deploy/README.md](../deploy/README.md)，这里列关键点：

- 使用 [deploy/docker-compose.prod.yml](../deploy/docker-compose.prod.yml)、[deploy/server.Dockerfile](../deploy/server.Dockerfile)、[deploy/Caddyfile](../deploy/Caddyfile)
- 复制 [deploy/.env.prod.example](../deploy/.env.prod.example) 为 `deploy/.env.prod`，至少修改：
  - `DOMAIN`、`PUBLIC_BASE_URL`、`CORS_ORIGINS`
  - `POSTGRES_PASSWORD`、`S3_SECRET_KEY`、`JWT_SECRET`
- 一键构建启动：

```bash
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml up -d --build
```

- 桌面端登录弹窗中把服务器地址改为 `https://你的域名`
- AI 模型：每个用户登录后在桌面端「设置 → AI 模型」各自配置自己的 Base / Key / 模型，按账号保存在服务端，同一账号多端共享；公网模式不共享服务端环境变量 Key
- 邮箱验证码：在 `deploy/.env.prod` 配置平台级 SMTP（`SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM`）并重启 `server`；不配置时用户仍可使用密码注册/登录
- 微信消息源回调地址：
  - `https://你的域名/api/v1/webhooks/wechat/sandbox`
  - `https://你的域名/api/v1/webhooks/wechat/subscription`

---

## 三、日志查看

### 本地部署日志

| 组件 | 查看方式 | 文件/容器 |
|---|---|---|
| 服务端 | `./scripts/local.sh logs server` | `logs/server.log` |
| 桌面端 | `./scripts/local.sh logs desktop` | `logs/desktop.stderr.log`、`logs/desktop.stdout.log`（仅脚本首次拉起时生成；已有进程不会重新重定向） |
| PostgreSQL | `./scripts/local.sh logs db` | 容器 `grainever-db-1` |
| MinIO | `./scripts/local.sh logs minio` | 容器 `grainever-minio-1` |

若服务端不是通过 `local.sh` 启动的（例如在终端执行 `cargo run`），日志直接输出在该终端窗口。

也可以直接使用 Docker / 文件命令：

```bash
tail -f logs/server.log
tail -f logs/desktop.stderr.log
docker compose logs -f --tail=200 db
docker compose logs -f --tail=200 minio
```

### 公网部署日志

```bash
# 服务端
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml logs -f --tail=200 server

# Caddy（HTTPS 证书、访问日志）
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml logs -f --tail=200 caddy

# 数据库 / 对象存储
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml logs -f --tail=200 db
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml logs -f --tail=200 minio
```

查看最近的错误：

```bash
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml logs --tail=500 server | grep -E "ERROR|WARN|失败|错误"
```

### 日志级别与常见日志含义

- 日志级别通过环境变量 `RUST_LOG` 控制，默认 `grainever_server=info,tower_http=warn`；排查问题可临时改为 `RUST_LOG=grainever_server=debug`
- `[HTTP] GET ... -> 200`：接口请求日志
- `[碎片] 已保存(待加工)`：碎片写入成功
- `[隐私] 命中敏感词规则`：自动归为私密
- `[验证码] 已发送邮箱验证码` / `发送邮件失败`：邮箱验证码发送结果
- `[安全提示]`：服务端启动时的配置警告（如未开鉴权、默认密钥等）
- 桌面端日志中 `[grainever]` 开头的是 Tauri 原生壳日志（宠物窗口、快捷键、文件等）

生产环境 Docker 日志已限制轮转（单文件 20MB、保留 5 个），避免长期运行撑满磁盘；本地 Docker 容器同样配置了轮转。

---

## 四、备份与恢复

- 公网：运行 `./scripts/backup-prod.sh`，备份 PostgreSQL 与 MinIO 到 `backups/`；恢复步骤见 [deploy/README.md](../deploy/README.md)
- 本地：数据在 Docker volume 中，可执行 `docker run --rm -v grainever_pgdata:/data:ro -v "$PWD/backups":/backup alpine:3.20 tar czf /backup/local-pgdata-$(date +%Y%m%d).tar.gz -C /data .`（MinIO 同理替换 volume 名）

---

## 五、常见问题

1. **8080 端口被占用**：`lsof -iTCP:8080 -sTCP:LISTEN` 查看占用进程；`local.sh up` 会检测到已有服务端并直接复用，不会重复启动
2. **服务端启动后对象存储显示未连接**：MinIO 首次启动稍慢，稍等后执行 `./scripts/local.sh restart`
3. **桌面端提示 401 / 要求登录**：确认服务器地址正确；公网模式需要注册或登录账号
4. **切换过公网服务器后本地打不开**：桌面端点击头像 → 登录弹窗 → 服务器 → 修改为 `http://127.0.0.1:8080` → 保存并测试
5. **公网打不开图片/头像**：确认服务端已开启文件鉴权且客户端已登录（附件 URL 会自动携带 token）
6. **公网跨域报错**：检查 `CORS_ORIGINS` 是否包含你使用的浏览器来源；Tauri 桌面端来源会自动允许
