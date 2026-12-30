# GrainEver 服务端公网部署

这套部署面向「公网服务器作为唯一云端中心，桌面端 / 移动端 / 微信作为入口」的模式。

## 组成

- `server`：Rust 后端（API + WebSocket + 后台加工 + 定时报告/推送）
- `db`：PostgreSQL 16（默认 `pgvector/pgvector:pg16`，启用 HNSW 向量索引；若无法拉取该镜像可设 `PG_IMAGE=postgres:16` 回退数组向量；数据持久化到 `grainever_prod_pgdata`）
- `minio`：对象存储（语音 / 图片 / 头像，持久化到 `grainever_prod_miniodata`）
- `caddy`：可选内置 HTTPS 反向代理与自动证书（对外 80/443；复用宿主机 Nginx 时使用 `docker-compose.existing-nginx.yml`，只启动 `db / minio / server`）

## 首次部署

1. 准备一台有公网 IP 的 Linux 服务器，把域名 A 记录解析到它，放行 80/443 端口。
2. 复制并填写环境变量：

```bash
cp deploy/.env.prod.example deploy/.env.prod
# 至少修改：DOMAIN、PUBLIC_BASE_URL、CORS_ORIGINS、POSTGRES_PASSWORD、S3_SECRET_KEY、JWT_SECRET
# JWT_SECRET 可用：openssl rand -hex 32
```

3. 构建并启动：

```bash
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml up -d --build
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml logs -f server
```

看到 `拾穗服务端已启动` 且 `对象存储:已连接` 即可。若 MinIO 还未就绪，可重启一次 `server`。

4. 默认账号：首次部署前在 `deploy/.env.prod` 设置 `DEFAULT_ACCOUNT_USERNAME` / `DEFAULT_ACCOUNT_PASSWORD`（至少 6 位强密码）/ `DEFAULT_ACCOUNT_EMAIL`，服务端首次启动时自动创建；未设置密码则不会创建默认账号。
   在桌面端登录弹窗点「服务器 → 修改」，填 `https://你的域名`，保存并测试后用默认账号登录，并尽快修改密码。

5. AI 模型配置：每个用户登录后，在桌面端「设置 → AI 模型」填写自己的服务商 Base / Key / 模型并保存。
   配置按账号保存在服务端，同一账号在其他设备登录后自动共享；不同用户之间彼此独立，公网模式下不使用环境变量共享 Key。

   注册方式：默认采用邀请制注册。已登录用户在桌面端右上角头像 →「账户设置 → 邀请好友」输入邮箱发送邀请，受邀人打开邀请链接在网页完成注册。邀请邮件依赖 `SMTP_*` 配置；未配置时可复制链接手动发送。旧白名单脚本仍保留为管理员兜底：

```bash
USE_PROD=1 ./scripts/whitelist.sh add friend@example.com "好友"
USE_PROD=1 ./scripts/whitelist.sh list
```

6. 找回密码邮箱验证码（可选）：在 `deploy/.env.prod` 填入 `SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM` 并重启 `server`。
   不配置 SMTP 时「忘记密码」不可用，用户仍可使用密码登录。以 QQ 邮箱为例：`smtp.qq.com`、端口 `465`、密码填邮箱 SMTP 授权码。

7. 微信消息源：在微信公众平台填写回调 URL：

```text
https://你的域名/api/v1/webhooks/wechat/sandbox
https://你的域名/api/v1/webhooks/wechat/subscription
```

并在桌面端「设置 → 消息源」填写对应 Token 与 AppID/Secret，保存后点保存即可触发校验。

多用户绑定：每个拾穗用户登录后，在「设置 → 消息源」生成一次性绑定码，再用要绑定的微信给公众号发送 `绑定 XXXX-XXXX`；消息会按发送者 openid 路由到对应账号。未绑定微信会收到绑定引导；通道尚无任何绑定微信时沿用配置归属账号接收。配置只有归属账号可修改。

8. 官网与下载页：服务端内置公开页面 `https://你的域名/`（产品介绍与下载）和 `https://你的域名/invite/<token>`（邀请注册）。安装包放到 `/opt/GrainEver/downloads/`，宿主机 Nginx 增加静态目录：

```nginx
location ^~ /downloads/ {
    alias /opt/GrainEver/downloads/;
    autoindex off;
}
```

然后把 `GrainEver_<version>_<arch>.dmg` 上传到该目录即可。

## pgvector 向量索引（默认启用）

默认部署使用自带 pgvector 扩展的 PostgreSQL 16 镜像 `pgvector/pgvector:pg16`，语义检索走 HNSW 近似最近邻索引。已有旧部署从 `postgres:16` 升级时只需更换镜像，数据目录兼容，不需要导出/导入数据库：

1. 先备份数据库：`./scripts/backup-prod.sh`。
2. 确认 `deploy/.env.prod` 里没有把 `PG_IMAGE` 固定为旧值 `postgres:16`（如需回退数组模式才设 `PG_IMAGE=postgres:16`）。
3. 拉取镜像并重建数据库容器（保留原 `pgdata` 卷）：

```bash
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml pull db
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml up -d --force-recreate db
```

4. 重新部署/重启 `server`。服务端启动时会自动检测 `vector` 扩展：

- 自动执行 `CREATE EXTENSION IF NOT EXISTS vector`；
- 按现有 `embeddings` 表的维度创建 `fragment_vec_<dim>` 表与 HNSW 索引（dim ≤ 2000 建 HNSW，更高维度用顺序扫描）；
- 把已有数组向量同步进向量表，之后语义检索自动优先走 pgvector，查询失败或未安装扩展时自动回退数组余弦；
- 日志会出现 `[向量] pgvector 就绪：维度 [...]`；未安装则出现 `[向量] pgvector 扩展未安装，继续使用数组向量余弦检索`。

5. 配置 Embedding 模型并补全向量后，`/api/v1/embeddings/status` 的 `backend` 会显示 `pgvector`，桌面端/移动端 AI 设置里也会显示「pgvector 索引」。

> 注意：数据库用户 `grainever` 需要权限执行 `CREATE EXTENSION`（compose 默认创建的 POSTGRES_USER 为超级用户，可直接创建）。若使用外部托管 PostgreSQL 且无权限安装扩展，服务端会自动回退数组方案，不影响使用。

## GitHub Actions 自动构建与自动部署（可选）

推送 `v*` tag 时，`Build Desktop Installers` workflow 会构建 macOS / Windows / Linux 三平台桌面端，生成 Release，并在配置了部署 Secrets 时自动把安装包和自动更新文件上传到服务器：

在 GitHub 仓库 **Settings → Secrets and variables → Actions** 配置：

| Secret | 必填 | 说明 |
|---|---|---|
| `DEPLOY_HOST` | 是 | 服务器 IP 或域名 |
| `DEPLOY_USER` | 是 | SSH 用户，例如 `root` |
| `DEPLOY_SSH_KEY` | 是 | SSH 私钥内容（需把对应公钥加入服务器 `~/.ssh/authorized_keys`） |
| `DEPLOY_PORT` | 否 | SSH 端口，默认 `22` |
| `DEPLOY_PATH` | 否 | 服务器部署目录，默认 `/opt/GrainEver` |

配置后每次 tag 构建会：

1. 只打包最终安装包与更新产物（不再上传 `.app` / AppDir 等大目录），artifact 和 Release Assets 下载会快很多；
2. 自动运行 `scripts/generate-update-manifest.mjs` 生成 `latest.json`；
3. 通过 SSH 把 `.dmg / .exe / .deb / .AppImage` 上传到 `$DEPLOY_PATH/downloads/`；
4. 把 `latest.json` 和所有带 `.sig` 签名的更新产物（`.app.tar.gz`、`*.zip`、AppImage 相关包等）上传到 `$DEPLOY_PATH/downloads/updates/`。

未配置 `DEPLOY_HOST` 时该 deploy job 会自动跳过，不影响普通构建。Android APK 仍由 EAS 构建，需要单独上传。服务端镜像（`grainever-server`）仍可按原来的方式更新；如需也可以在 Actions 中构建并推送 GHCR 后让服务器直接 `docker compose pull server`。

## 服务端镜像由 GitHub Actions 构建（推荐）

`.github/workflows/build-server.yml` 会在推送 `v*` tag 或手动触发时，在 GitHub 的 Linux x86_64 原生环境构建 `deploy/server.Dockerfile` 并推送到 GHCR：

- `ghcr.io/tankingsley/grainever-server:latest`
- `ghcr.io/tankingsley/grainever-server:<tag>`

这样不需要在 Mac 上通过 QEMU 模拟 `linux/amd64` 构建（会非常慢），服务器也不需要传输大镜像 tar。

首次使用步骤：

1. 等第一次 workflow 成功后，在 GitHub 仓库的 **Packages → grainever-server → Package settings** 把可见性设置为 **Public**（公开包无需登录即可 docker pull）；  
   如果不想公开，也可以在服务器上执行 `docker login ghcr.io`（用有 `read:packages` 权限的 GitHub PAT）。
2. 在 `deploy/.env.prod` 设置：

```bash
SERVER_IMAGE=ghcr.io/tankingsley/grainever-server:latest
```

3. 以后发版只需在服务器执行：

```bash
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml pull server
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml up -d server
```

或固定到某个版本：

```bash
SERVER_IMAGE=ghcr.io/tankingsley/grainever-server:v0.1.27
```

> 注意：在 Apple Silicon Mac 上本地 `docker build --platform linux/amd64` 会走 QEMU 模拟，冷构建可能需要数小时；请优先使用该 workflow 或 Linux x86_64 服务器本地构建。

## 接入自建 Embedding / Rerank 模型服务（可选）

如果宿主机上已有自建的 Embedding / Rerank HTTP 服务（例如 OctoEver 的 8004 / 8002 端口），可在 `deploy/.env.prod` 配置：

```bash
# OctoEver Embedding：POST /embed  {"texts":[...],"model":"..."}
EMBEDDING_BASE_URL=http://host.docker.internal:8004/embed
EMBEDDING_MODEL=BAAI/bge-small-zh-v1.5
EMBEDDING_API_KEY=local

# OctoEver Reranker：POST /rerank  {"pairs":[[query,doc],...]}
RERANK_BASE_URL=http://host.docker.internal:8002
```

compose 已给 `server` 加上 `host.docker.internal:host-gateway`。生效后：

- Embedding 对所有账号默认生效（用户在桌面/移动端自己保存的 Embedding 配置优先）；启动/调用后通过补全向量写入 `embeddings` 与对应 `fragment_vec_<维度>` 表；
- Rerank 用于 `/api/v1/ask`、`/api/v1/search` 和项目问答的精排，未配置或调用失败时自动退回 RRF 排序；
- 通过 `/api/v1/ai/status` 可看到 `embedding`、`rerank` 是否启用；
- 如自建服务没有鉴权，请用防火墙/安全组限制 8002、8004 只允许本机或内网访问，不要直接暴露公网。

## 备份

```bash
./scripts/backup-prod.sh
# 建议加入 crontab，例如每天凌晨 3 点：
# 0 3 * * * /path/to/GrainEver/scripts/backup-prod.sh >> /var/log/grainever-backup.log 2>&1
```

恢复：

```bash
# PostgreSQL
gunzip -c backups/postgres-YYYYMMDD-HHMMSS.sql.gz | \
  docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml exec -T db \
  psql -U grainever -d grainever

# 恢复环境变量/密钥（如换服务器或重建目录）
cp backups/env-YYYYMMDD-HHMMSS.backup deploy/.env.prod
chmod 600 deploy/.env.prod

# MinIO（会覆盖当前对象，先停 server）
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml stop server
docker run --rm -v grainever_prod_miniodata:/data \
  -v "$PWD/backups":/backup alpine:3.20 \
  sh -c "rm -rf /data/* && tar xzf /backup/minio-YYYYMMDD-HHMMSS.tar.gz -C /data"
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml start server
```

## 说明

- 客户端附件通过文件接口带登录态（`?token=`）加载，服务端会校验文件归属当前用户。
- 私密碎片的正文、摘要、元数据在数据库中使用 AES-256-GCM 字段加密存储；加密密钥来自 `DATA_ENCRYPTION_KEY`（未配置时由 `JWT_SECRET` 派生）。附件原文件仍保存在对象存储中并通过鉴权访问。
- **密钥固定与备份**：`DATA_ENCRYPTION_KEY` / `JWT_SECRET` 配置后不要修改，否则已有私密数据将无法解密；`scripts/backup-prod.sh` 会同时备份 `deploy/.env.prod` 为 `backups/env-*.backup`（权限 600），请与数据库备份一起妥善保管。
- 验证码最多尝试 10 次即作废；同一账号密码登录连续失败 10 次会临时锁定 15 分钟。
- 报告 / 重温 / 今日小笺按北京时间调度：compose 中 server 设置了 `TZ: ${TZ:-Asia/Shanghai}`，运行镜像默认也设置 `TZ=Asia/Shanghai`；若到点未生成，先用 `docker compose ... exec server date` 确认输出为 CST，并检查日志中的 `[重温]` / `已生成昨日重温`。
- `AUTH_REQUIRED=true` 时未登录请求返回 401，桌面端会自动弹出登录并提示重新登录。
- AI 模型配置按用户保存在 `user_settings`（`ai.*` 前缀）；同一账号跨端共享，不同用户互相隔离。
- 本地单用户模式（`AUTH_REQUIRED=false`）下仍可使用环境变量 `AI_*` 作为默认配置。
