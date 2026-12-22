# GrainEver 服务端公网部署

这套部署面向「公网服务器作为唯一云端中心，桌面端 / 移动端 / 微信作为入口」的模式。

## 组成

- `server`：Rust 后端（API + WebSocket + 后台加工 + 定时报告/推送）
- `db`：PostgreSQL 16 + pgvector（数据持久化到 `grainever_prod_pgdata`）
- `minio`：对象存储（语音 / 图片 / 头像，持久化到 `grainever_prod_miniodata`）
- `caddy`：HTTPS 反向代理与自动证书，对外只暴露 80/443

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

4. 注册第一个账号：在桌面端登录弹窗点「服务器 → 修改」，填 `https://你的域名`，保存并测试后选择「注册账号」。

5. AI 模型配置：每个用户登录后，在桌面端「设置 → AI 模型」填写自己的服务商 Base / Key / 模型并保存。
   配置按账号保存在服务端，同一账号在其他设备登录后自动共享；不同用户之间彼此独立，公网模式下不使用环境变量共享 Key。

6. 邮箱验证码（可选）：在 `deploy/.env.prod` 填入 `SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM` 并重启 `server`。
   不配置 SMTP 时邮箱验证码不可用，用户仍可使用密码注册/登录。以 QQ 邮箱为例：`smtp.qq.com`、端口 `465`、密码填邮箱 SMTP 授权码。

7. 微信消息源：在微信公众平台填写回调 URL：

```text
https://你的域名/api/v1/webhooks/wechat/sandbox
https://你的域名/api/v1/webhooks/wechat/subscription
```

并在桌面端「设置 → 消息源」填写对应 Token 与 AppID/Secret，保存后点保存即可触发校验。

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

# MinIO（会覆盖当前对象，先停 server）
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml stop server
docker run --rm -v grainever_prod_miniodata:/data \
  -v "$PWD/backups":/backup alpine:3.20 \
  sh -c "rm -rf /data/* && tar xzf /backup/minio-YYYYMMDD-HHMMSS.tar.gz -C /data"
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml start server
```

## 说明

- 客户端附件通过文件接口带登录态（`?token=`）加载，服务端会校验文件归属当前用户。
- `AUTH_REQUIRED=true` 时未登录请求返回 401，桌面端会自动弹出登录并提示重新登录。
- AI 模型配置按用户保存在 `user_settings`（`ai.*` 前缀）；同一账号跨端共享，不同用户互相隔离。
- 本地单用户模式（`AUTH_REQUIRED=false`）下仍可使用环境变量 `AI_*` 作为默认配置。
