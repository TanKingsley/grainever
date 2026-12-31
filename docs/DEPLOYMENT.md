# 拾穗 GrainEver 部署手册

拾穗的部署分为两种模式，代码是同一套，只是运行位置和安全配置不同：

| 模式 | 适用场景 | 需要什么 |
|---|---|---|
| **本地部署** | 只在自己电脑上用，或局域网内手机连接 | 本机 Docker（PostgreSQL + MinIO）+ 本机后端 + 桌面端 App |
| **公网部署** | 多设备任意网络访问、微信消息源回调、对外分享报告 | 云服务器 + 域名 + HTTPS 反向代理 + Docker / 预构建镜像 |

> 桌面端 App 本身不包含后端能力，即使是本地模式也需要运行 `grainever-server` 和数据库 / 对象存储。

---

## 一、本地部署

### 1. 前置条件

- macOS / Linux
- Docker Desktop 或 Docker Engine（含 `docker compose`）
- Rust（首次或代码更新后由脚本自动 `cargo build`）
- 已打包好的桌面端 `/Applications/GrainEver.app`（如果没有，先执行 `./scripts/build-desktop-dmg.sh` 或用 `pnpm --filter @grainever/desktop tauri build --bundles app`）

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

桌面端开发模式默认连接 `http://127.0.0.1:8080`。如果之前改过服务器地址，可在登录页「服务器 → 修改」改回该地址。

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

根目录 npm scripts：`pnpm deploy:local`、`pnpm local:status`、`pnpm local:logs`、`pnpm local:down`。

### 4. 本地模式配置

- `AUTH_REQUIRED=false`：单用户免登录
- `AUTH_DEV_MODE=true`：验证码直接回显，方便本机调试
- 如需测试邮箱验证码，在 `.env` 配置 `SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM` 并设 `AUTH_DEV_MODE=false`
- AI Key：本地单用户模式可用 `.env` 环境变量默认配置，也会被桌面端「设置 → AI 模型」里当前账号保存的配置覆盖
- 数据位置：Docker volume `grainever_pgdata`、`grainever_miniodata`；`local.sh down` 不会删除数据
- 默认账号：通过 `.env` 的 `DEFAULT_ACCOUNT_USERNAME` / `DEFAULT_ACCOUNT_PASSWORD`（至少 6 位） / `DEFAULT_ACCOUNT_EMAIL` 配置，服务端启动时若账号不存在则自动创建；未设置密码时不创建默认账号；已存在账号只补绑缺失邮箱，不覆盖密码
- 邀请制注册：登录后在账户设置中输入对方邮箱发送邀请，受邀人打开邀请链接在网页上创建账号；旧 `scripts/whitelist.sh` 白名单方式保留兼容

### 5. 手动方式（脚本不可用时）

```bash
docker compose up -d db minio
cargo run -p grainever-server
open -a /Applications/GrainEver.app
```

---

## 二、公网部署

下面按「本地构建 Linux 镜像 → 手动上传 → 服务器 `docker load` → Nginx HTTPS → 启动」流程说明。

### 2.1 前置准备

1. **服务器**：Linux（Ubuntu 22.04/24.04 为例，其他发行版命令类似），建议至少 2 核 4G；服务器内存紧张时不要在服务器上编译 Rust，只在本地构建镜像上传。
2. **域名解析**：域名新增 A 记录指向服务器公网 IP，例如：

   ```bash
   dig +short 你的域名
   # 必须返回服务器公网 IP
   ```

   > 中国大陆地域服务器使用 80/443 提供 Web 服务通常要求域名完成 ICP 备案；香港/海外地域不需要。

3. **安全组 / 防火墙**：放行 `22`、`80`、`443`；**不要**对公网开放 8080、5432、9000。
4. **确认端口**：如果服务器已有 Nginx 等服务占用 80/443，使用「已有 Nginx 反代」方案（见 2.5），不要启动内置 Caddy。

   ```bash
   ss -tulpn | grep -E ':(80|443|8080)\b'
   ```

   8080 应保持空闲；如果被占用，后文把宿主机端口映射改成 `18080`。

### 2.2 本地构建服务端镜像

在 Mac 上执行：

```bash
cd /Users/changc_cq/GrainEver

docker build --platform linux/amd64 \
  -f deploy/server.Dockerfile \
  -t grainever-server:latest .
```

说明：

- 镜像里只包含 `grainever-server` 后端二进制，不包含 Caddy/Nginx
- 服务器是 x86_64 时必须加 `--platform linux/amd64`；如果是 ARM 服务器改成 `linux/arm64`
- Dockerfile 默认使用国内源：Debian apt 走 `mirrors.tencent.com`，Cargo 走 `mirrors.aliyun.com` 稀疏索引；如镜像临时不可用（502/504），可通过 `--build-arg APT_MIRROR=... --build-arg CARGO_MIRROR=sparse+https://mirrors.ustc.edu.cn/crates.io-index/` 覆盖
- Apple Silicon 上编译 x86_64 建议在 Docker Desktop → Settings → General 勾选 **Use Rosetta for x86_64/amd64 emulation on Apple Silicon**，并适当调高 CPU/内存
- 国内拉取基础镜像慢时，可先通过镜像源拉取再打标签：

  ```bash
  for m in https://docker.m.daocloud.io https://docker.1ms.run https://docker.1panel.live; do
    printf '%-32s ' "$m"; curl -s -o /dev/null -w '%{http_code} %{time_total}s\n' --max-time 8 "$m/v2/"
  done

  # 假设 docker.m.daocloud.io 最快
  docker pull --platform linux/amd64 docker.m.daocloud.io/library/rust:1-bookworm
  docker tag docker.m.daocloud.io/library/rust:1-bookworm rust:1-bookworm
  docker pull --platform linux/amd64 docker.m.daocloud.io/library/debian:bookworm-slim
  docker tag docker.m.daocloud.io/library/debian:bookworm-slim debian:bookworm-slim
  ```

第一次 Rust release 编译较慢（几分钟到十几分钟）属于正常现象。

构建完成后检查架构并导出：

```bash
docker image inspect grainever-server:latest --format '{{.Architecture}}'
# 必须是 amd64（或与服务器一致）

docker save grainever-server:latest | gzip > grainever-server-latest.tar.gz
ls -lh grainever-server-latest.tar.gz
```

### 2.3 上传镜像与部署文件到服务器

服务器上只需以下内容，不需要上传源码：

- `grainever-server-latest.tar.gz`（镜像归档）
- `deploy/docker-compose.prod.yml`
- `deploy/docker-compose.existing-nginx.yml`（使用现有 Nginx 时）
- `deploy/Caddyfile`（仅使用内置 Caddy 时需要）
- `deploy/.env.prod.example`
- `scripts/whitelist.sh`、`scripts/backup-prod.sh`

#### 方式 A：`scp` 上传（推荐）

```bash
ssh root@<服务器IP> "mkdir -p /opt/GrainEver/deploy /opt/GrainEver/scripts /opt/GrainEver/backups"

cd /Users/changc_cq/GrainEver
scp grainever-server-latest.tar.gz root@<服务器IP>:/opt/GrainEver/
scp deploy/docker-compose.prod.yml \
    deploy/docker-compose.existing-nginx.yml \
    deploy/.env.prod.example \
    root@<服务器IP>:/opt/GrainEver/deploy/
scp scripts/whitelist.sh scripts/backup-prod.sh \
    root@<服务器IP>:/opt/GrainEver/scripts/
```

#### 方式 B：手动上传文件包

只能通过云控制台/面板上传文件时，先把部署文件打成一个普通 tar.gz：

```bash
cd /Users/changc_cq/GrainEver
tar -czf grainever-deploy.tar.gz \
  deploy/docker-compose.prod.yml \
  deploy/docker-compose.existing-nginx.yml \
  deploy/.env.prod.example \
  scripts/whitelist.sh \
  scripts/backup-prod.sh
```

上传 `grainever-server-latest.tar.gz` 和 `grainever-deploy.tar.gz` 到服务器 `/opt/GrainEver/` 后：

```bash
cd /opt/GrainEver
tar -xzf grainever-deploy.tar.gz
chmod +x scripts/*.sh
```

服务器上需要安装 Docker 与 compose 插件；国内拉镜像可配置：

```bash
mkdir -p /etc/docker
cat > /etc/docker/daemon.json <<'JSON'
{
  "registry-mirrors": ["https://mirror.ccs.tencentyun.com"]
}
JSON
systemctl daemon-reload && systemctl restart docker
```

> `mirror.ccs.tencentyun.com` 仅腾讯云 CVM 内网可用。

### 2.4 服务器导入镜像

镜像 tar.gz **不是普通源码包，不要用 tar 解压**：

```bash
cd /opt/GrainEver
gunzip -c grainever-server-latest.tar.gz | docker load
# 或：docker load -i grainever-server-latest.tar.gz

docker images | grep grainever-server
rm -f grainever-server-latest.tar.gz
```

### 2.5 域名 HTTPS 与 Nginx

#### 方案 A：使用仓库内置 Caddy（80/443 空闲时）

生产 compose 已带 `caddy` 服务，`deploy/Caddyfile` 自动申请/续期 HTTPS 证书：

```caddy
{$DOMAIN} {
    encode zstd gzip
    reverse_proxy server:8080
}
```

直接使用默认 compose（不加载 existing-nginx override）即可，只暴露 80/443。

#### 方案 B：复用服务器已有 Nginx（推荐，80/443 已被占用时）

前提：宿主机 Nginx 已占用 80/443，例如已有其他站点；`deploy/docker-compose.existing-nginx.yml` 会把 `server` 映射到 `127.0.0.1:8080`，并给 `caddy` 加 `profiles` 使之默认不启动。

先确认 Nginx 配置文件位置与证书方式：

```bash
nginx -T 2>&1 | grep -E "configuration file|include |server_name|ssl_certificate|proxy_pass" | head -n 80
```

1. **写临时 HTTP 站点配置**（先让 certbot 能验证域名）：

   ```bash
   mkdir -p /var/www/html
   cat > /etc/nginx/sites-enabled/grainever <<'NGINX'
   server {
       listen 80;
       server_name 你的域名;

       location ^~ /.well-known/acme-challenge/ {
           root /var/www/html;
       }

       location / {
           proxy_pass http://127.0.0.1:8080;
           proxy_http_version 1.1;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_read_timeout 3600s;
           proxy_send_timeout 3600s;
           client_max_body_size 30m;
       }
   }
   NGINX

   nginx -t && nginx -s reload
   ```

2. **申请域名证书**（服务器已安装 certbot 时）：

   ```bash
   certbot certonly --webroot \
     -w /var/www/html \
     -d 你的域名
   ```

   确认证书：

   ```bash
   certbot certificates
   ```

   证书路径通常是：

   ```text
   /etc/letsencrypt/live/你的域名/fullchain.pem
   /etc/letsencrypt/live/你的域名/privkey.pem
   ```

3. **替换为完整 HTTPS 配置**：

   ```nginx
   server {
       listen 80;
       server_name 你的域名;

       location ^~ /.well-known/acme-challenge/ {
           root /var/www/html;
       }

       location / {
           return 301 https://$host$request_uri;
       }
   }

   server {
       listen 443 ssl http2;
       server_name 你的域名;

       ssl_certificate     /etc/letsencrypt/live/你的域名/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/你的域名/privkey.pem;

       # 保留 ACME 路径，避免自动续期验证被反代成 502
       location ^~ /.well-known/acme-challenge/ {
           root /var/www/html;
       }

       client_max_body_size 30m;

       # 官网下载页的安装包目录（把 DMG / APK 上传到 /opt/GrainEver/downloads/）
       location ^~ /downloads/ {
           alias /opt/GrainEver/downloads/;
           autoindex off;
           add_header Cache-Control "public, max-age=86400";
       }

       location / {
           proxy_pass http://127.0.0.1:8080;
           proxy_http_version 1.1;

           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;

           # WebSocket 实时同步
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_read_timeout 3600s;
           proxy_send_timeout 3600s;
       }
   }
   ```

   检查并重载：

   ```bash
   nginx -t && nginx -s reload
   ```

   说明：
   - `proxy_pass http://127.0.0.1:8080` 指向本机 Docker 映射的回环端口，不是公网 IP
   - `location /` 中不能省略 WebSocket 升级头与超时，否则桌面端实时同步会断线
   - `client_max_body_size 30m` 与后端附件上传上限保持一致
   - 如果 8080 被占用，把 override 里的映射改为 `127.0.0.1:18080:8080`，Nginx 同步改为 `proxy_pass http://127.0.0.1:18080;`

4. **配置证书自动续期与 Nginx 自动重载**：

   ```bash
   systemctl status certbot.timer --no-pager
   systemctl enable --now certbot.timer

   mkdir -p /etc/letsencrypt/renewal-hooks/deploy
   cat > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh <<'SH'
   #!/bin/sh
   /usr/sbin/nginx -t && /usr/sbin/nginx -s reload
   SH
   chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

   # 验证自动续期流程（不会替换正式证书）
   certbot renew --dry-run
   ```

   出现 `Congratulations, all simulated renewals succeeded` 即成功。之后 certbot 会在到期前约 30 天自动续期并重载 Nginx。

   **常见续期失败**：`Invalid response ... 502` —— 通常是 80 端口整站 301 跳到 HTTPS，而 HTTPS 的 `location /` 又反代到尚未启动的后端。检查 HTTP 和 HTTPS server 块里都包含 `location ^~ /.well-known/acme-challenge/ { root /var/www/html; }`，并且 80 端口不要用 server 级 `return 301`，把跳转放在 `location /` 里。

5. **验证挑战文件可访问**：

   ```bash
   mkdir -p /var/www/html/.well-known/acme-challenge
   echo ok > /var/www/html/.well-known/acme-challenge/test
   chmod -R 755 /var/www/html
   curl -i http://你的域名/.well-known/acme-challenge/test
   # 期望 200 和 ok，而不是 301/502
   rm -f /var/www/html/.well-known/acme-challenge/test
   ```

### 2.6 配置生产环境变量

```bash
cd /opt/GrainEver
cp -n deploy/.env.prod.example deploy/.env.prod
chmod 600 deploy/.env.prod
```

字段说明：

| 变量 | 说明 |
|---|---|
| `DOMAIN` | 域名，例如 `grainever.example.com` |
| `PUBLIC_BASE_URL` | `https://你的域名`，用于分享/推送链接 |
| `CORS_ORIGINS` | `https://你的域名`；Tauri 桌面端来源会自动允许 |
| `POSTGRES_PASSWORD` | 现场随机生成，GrainEver 自己的 Postgres 容器密码 |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | MinIO 账号密码，Secret 现场随机生成 |
| `JWT_SECRET` | 随机密钥，签发登录 token；**配置后不要修改** |
| `DATA_ENCRYPTION_KEY` | 私密字段 AES-256-GCM 加密密钥；**配置后不要修改** |
| `AUTH_REQUIRED` / `AUTH_DEV_MODE` | 公网必须是 `true` / `false` |
| `DEFAULT_ACCOUNT_USERNAME` | 默认账号用户名，默认 `grainever` |
| `DEFAULT_ACCOUNT_PASSWORD` | 默认账号密码（至少 6 位），首次部署必须自行设置；留空则不创建默认账号 |
| `DEFAULT_ACCOUNT_EMAIL` | 默认账号邮箱，首次部署时按需设置 |
| `SMTP_*` | 平台级 SMTP，用于「忘记密码」邮箱验证码；不配置则忘记密码不可用，不影响密码登录 |

可以一条命令自动填好域名和随机密钥：

```bash
cd /opt/GrainEver
PG_PW=$(openssl rand -hex 16)
S3_PW=$(openssl rand -hex 16)
JWT=$(openssl rand -hex 32)
DATA_KEY=$(openssl rand -hex 32)

sed -i \
  -e "s|^DOMAIN=.*|DOMAIN=你的域名|" \
  -e "s|^PUBLIC_BASE_URL=.*|PUBLIC_BASE_URL=https://你的域名|" \
  -e "s|^CORS_ORIGINS=.*|CORS_ORIGINS=https://你的域名|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${PG_PW}|" \
  -e "s|^S3_SECRET_KEY=.*|S3_SECRET_KEY=${S3_PW}|" \
  -e "s|^JWT_SECRET=.*|JWT_SECRET=${JWT}|" \
  -e "s|^DATA_ENCRYPTION_KEY=.*|DATA_ENCRYPTION_KEY=${DATA_KEY}|" \
  deploy/.env.prod

# 如果模板里缺少 PUBLIC_BASE_URL，补一行
grep -q '^PUBLIC_BASE_URL=' deploy/.env.prod || \
  echo 'PUBLIC_BASE_URL=https://你的域名' >> deploy/.env.prod

# 检查占位符已清除
grep -c '请替换' deploy/.env.prod   # 应为 0
```

> `DATA_ENCRYPTION_KEY` / `JWT_SECRET` 一旦开始使用就不要再修改，否则已有私密内容（数据库字段 + MinIO 附件对象）无法解密、用户 token 失效；它们是密钥，请和 `deploy/.env.prod` 一起妥善备份。MinIO 中上传的音频、图片、头像会使用同一密钥加密存储，服务端读取时透明解密。

SMTP 配置示例（以 yeah.net / QQ 邮箱为例）：

```env
SMTP_HOST=smtp.yeah.net
SMTP_PORT=465
SMTP_USER=your@yeah.net
SMTP_PASS=邮箱授权码
SMTP_FROM=your@yeah.net
```

### 2.7 启动 GrainEver

#### 使用现有 Nginx（不启动 Caddy）

```bash
cd /opt/GrainEver

docker compose \
  --env-file deploy/.env.prod \
  -f deploy/docker-compose.prod.yml \
  -f deploy/docker-compose.existing-nginx.yml \
  up -d
```

`existing-nginx.yml` 会：
- 把 server 映射到 `127.0.0.1:8080` 供本机 Nginx 访问
- 禁用 Caddy（`profiles: ["caddy"]`），所以默认只启动 `db / minio / server`

确认：

```bash
docker compose \
  --env-file deploy/.env.prod \
  -f deploy/docker-compose.prod.yml \
  -f deploy/docker-compose.existing-nginx.yml \
  ps

curl https://你的域名/health
# 期望 {"ok":true}
```

#### 使用内置 Caddy（80/443 空闲）

```bash
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml up -d
```

### 2.8 首次登录与初始化

服务端日志正常会显示：

```text
数据库迁移完成
[账户] 已创建默认账号 grainever（邮箱 ...）
[启动] 对象存储:已连接 | AI 模型:按用户配置（登录后在设置页填写，同一账号多端共享）
拾穗服务端已启动: http://0.0.0.0:8080
```

桌面端登录页 →「服务器 → 修改」填 `https://你的域名` → 保存并测试。

默认账号登录（「密码登录」Tab）：

- 用户名：`DEFAULT_ACCOUNT_USERNAME`（默认 `grainever`）
- 密码：你在 `.env.prod` 中设置的 `DEFAULT_ACCOUNT_PASSWORD`
- 也可用 `DEFAULT_ACCOUNT_EMAIL` 中设置的邮箱 + 同一密码

登录后立即在头像账户设置里修改默认密码。

#### 邀请制注册

新用户注册以邀请制为主，旧的 `registration_allowlist` 白名单脚本保留为兼容兜底。

1. 已登录用户在桌面端点右上角头像 →「账户设置 → 邀请好友」；
2. 输入对方邮箱并点击「发送邀请」；
3. 服务端生成一次性邀请链接（7 天有效，数据库只存 token 哈希），通过平台 SMTP 发送邮件；
4. 如果服务端未配置 SMTP 或邮件发送失败，界面会保留「复制链接」按钮，可手动发给对方；
5. 受邀人打开 `https://你的域名/invite/<token>`，在网页上填写邮箱并设置密码，即可完成注册，成功页直接提供客户端下载；
6. 也可以在桌面端「注册账号」Tab 粘贴邀请链接或邀请码完成注册。

邀请邮件依赖 `deploy/.env.prod` 中的 `SMTP_*` 配置（与找回密码共用）。没有配置 SMTP 时仍可手动复制链接；建议配置发件域名 SPF/DKIM，减少进入垃圾箱。

邀请安全与限制：

- 每个用户最多同时保留 10 个待接受邀请，每小时最多创建 20 个；
- 邀请绑定邮箱，注册时必须使用该邮箱；
- 邀请链接一次性且 7 天过期，可在账户设置里撤销；
- 注册接口 `POST /api/v1/auth/register` 支持 `invite_token`；旧白名单路径仍兼容。

旧白名单脚本（仅管理员兜底）：

```bash
cd /opt/GrainEver
USE_PROD=1 ./scripts/whitelist.sh add friend@example.com "好友"
USE_PROD=1 ./scripts/whitelist.sh list
USE_PROD=1 ./scripts/whitelist.sh remove friend@example.com
```

#### 官网与客户端下载页

服务端内置了公开官网与邀请注册页：

- `GET /`：产品介绍与客户端下载页（无需登录）
- `GET /invite/{token}`：邀请注册页（调用公开邀请校验与注册接口）
- 下载文件目录：`/opt/GrainEver/downloads/`，由宿主机 Nginx 的 `location ^~ /downloads/` 静态托管

上传安装包：

```bash
ssh root@<服务器IP> "mkdir -p /opt/GrainEver/downloads"
scp target/release/bundle/dmg/GrainEver_0.1.27_aarch64.dmg root@<服务器IP>:/opt/GrainEver/downloads/
```

然后在 Nginx 配置中加入（见 2.5 节完整示例）：

```nginx
location ^~ /downloads/ {
    alias /opt/GrainEver/downloads/;
    autoindex off;
    add_header Cache-Control "public, max-age=86400";
}
```

`nginx -t && nginx -s reload` 后访问 `https://你的域名/` 即可看到官网与下载按钮。下载页当前只开放 macOS Apple Silicon DMG，Android / iOS / Windows / Linux 为“即将开放”占位；发布新版本时同步更新 `apps/server/static/index.html` 中的文件名与版本号。

#### AI 模型与微信消息源

- AI 模型：每个用户登录后在桌面端「设置 → AI 模型」填写自己的 Base / Key / Model；按账号保存在服务端，同一账号多端共享，不同用户互相隔离
- 微信回调地址：
  - `https://你的域名/api/v1/webhooks/wechat/sandbox`
  - `https://你的域名/api/v1/webhooks/wechat/subscription`
- 微信多用户绑定：同一公众号可服务多个拾穗账号。用户登录各自拾穗后，在「设置 → 消息源 → 已绑定微信」点击生成绑定码，再用要绑定的微信给公众号发送 `绑定 XXXX-XXXX`（10 分钟内有效、一次性）。服务端按发送者 `openid` 查找 `wechat_bindings` 并路由到对应用户；未绑定发送者会收到引导回复。若通道尚未有任何绑定微信，则兼容旧逻辑由配置归属账号接收；配置本身只有归属账号可修改。
- 个人订阅号能力限制：没有客服消息 / 模板消息权限，后端固定为被动回复、拒绝开启主动推送；语音消息无法拿到微信转写结果；管理员微信不能给自己发私信，请用另一个微信关注并发送绑定码；结果只在桌面端显示。

### 2.9 备份与恢复

首次部署后执行：

```bash
cd /opt/GrainEver
./scripts/backup-prod.sh
ls -lh backups/
```

生成三个文件：

- `postgres-YYYYMMDD-HHMMSS.sql.gz`
- `minio-YYYYMMDD-HHMMSS.tar.gz`
- `env-YYYYMMDD-HHMMSS.backup`（含 `JWT_SECRET`、`DATA_ENCRYPTION_KEY`、数据库密码等，权限 600）

加入 crontab：

```bash
crontab -e
# 加入：
0 3 * * * /opt/GrainEver/scripts/backup-prod.sh >> /var/log/grainever-backup.log 2>&1
```

恢复步骤见 [deploy/README.md](../deploy/README.md)。**不要执行 `docker compose ... down -v`**（会删除数据卷）；**不要修改 `JWT_SECRET` / `DATA_ENCRYPTION_KEY`**；更换服务器时务必连同 env 备份一起迁移。

### 2.10 后续更新

本地重新构建并上传：

```bash
cd /Users/changc_cq/GrainEver
docker build --platform linux/amd64 -f deploy/server.Dockerfile -t grainever-server:latest .
docker save grainever-server:latest | gzip > grainever-server-latest.tar.gz
scp grainever-server-latest.tar.gz root@<服务器IP>:/opt/GrainEver/
```

服务器：

```bash
cd /opt/GrainEver
./scripts/backup-prod.sh
gunzip -c grainever-server-latest.tar.gz | docker load
rm -f grainever-server-latest.tar.gz

# 使用现有 Nginx 时：
docker compose \
  --env-file deploy/.env.prod \
  -f deploy/docker-compose.prod.yml \
  -f deploy/docker-compose.existing-nginx.yml \
  up -d --force-recreate server
```

只重建 `server` 容器，数据库、MinIO、Nginx 不受影响。如果改了 `deploy/docker-compose.prod.yml`（例如时区 `TZ=Asia/Shanghai`），也要重新上传该文件并执行同样命令。

### 2.11 资源与运维提示

- 推荐使用「本地构建镜像 + 上传」方案，避免低配服务器上 Rust 编译 OOM
- 部署前检查 `ss -tulpn | grep -E ':(80|443|8080)\b'`、`free -h`、`df -h`、`docker system df`
- 启动后观察 `docker stats --no-stream`、`free -h`、`df -h`
- 生产环境 Grafana/告警、监控为后续可选项

---

## 三、日志查看

### 本地部署日志

| 组件 | 查看方式 | 文件 / 容器 |
|---|---|---|
| 服务端 | `./scripts/local.sh logs server` | `logs/server.log` |
| 桌面端 | `./scripts/local.sh logs desktop` | `logs/desktop.stderr.log`、`logs/desktop.stdout.log`（仅脚本首次拉起时生成） |
| PostgreSQL | `./scripts/local.sh logs db` | 容器 `grainever-db-1` |
| MinIO | `./scripts/local.sh logs minio` | 容器 `grainever-minio-1` |

### 公网部署日志

使用现有 Nginx 时：

```bash
cd /opt/GrainEver
DC="docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml -f deploy/docker-compose.existing-nginx.yml"

$DC logs -f --tail=200 server
$DC logs -f --tail=200 db
$DC logs -f --tail=200 minio

# 查看最近错误
$DC logs --tail=500 server | grep -E "ERROR|WARN|失败|错误"
```

Nginx 日志（宿主机）：

```bash
tail -f /var/log/nginx/access.log
tail -f /var/log/nginx/error.log
```

使用内置 Caddy 时查看 `caddy` 日志：

```bash
docker compose --env-file deploy/.env.prod -f deploy/docker-compose.prod.yml logs -f --tail=200 caddy
```

### 日志级别与常见日志含义

- `RUST_LOG` 控制级别，默认 `grainever_server=info,tower_http=warn`；排查问题可改为 `grainever_server=debug`
- `[HTTP] GET ... -> 200`：接口请求日志
- `[碎片] 已保存(待加工)`：碎片写入成功
- `[隐私] 命中敏感词规则`：自动归为私密
- `[验证码] 已发送邮箱验证码` / `发送邮件失败`：找回密码邮箱验证码发送结果
- `[安全提示]`：启动时配置警告（未开鉴权、默认密钥、未配 SMTP 等）
- 生成每日报告 / 昨日重温 / 今日小笺的日志每个用户每天只会出现一次；**容器时区**由 compose 的 `TZ=Asia/Shanghai` 控制（运行镜像也默认 `ENV TZ=Asia/Shanghai`），调度器只处理有非私密碎片的用户，空账号不会生成空报告刷日志
- `[微信] 处理绑定命令 ... reply=...`：收到 `绑定 XXXX-XXXX` / `解绑` 命令并完成处理；`[微信] 收到消息 ...` / `[微信] 已入库 ...` 为普通消息链路
- 日志中大量 `GET / -> 404`、`/.git/config`、`/.svn/...`、`nmaplowercheck...` 等是公网扫描器探测，不是程序故障；`GET /` 返回 404 也是正常（后端没有网页首页，接口在 `/api/v1/...`，公开报告在 `/r/{id}`）
- 桌面端 `[grainever]` 开头的是 Tauri 原生壳日志
- Docker 日志限制轮转（生产单文件 20MB × 5，本地 10MB × 3）

---

## 四、常见问题

### 部署与端口相关

1. **8080 端口被占用**：`ss -tulpn | grep ':8080'`；修改 `deploy/docker-compose.existing-nginx.yml` 为 `127.0.0.1:18080:8080`，同步修改 Nginx `proxy_pass http://127.0.0.1:18080;`
2. **已有 Nginx 占用 80/443**：使用 `existing-nginx.yml` 并只启动 `db / minio / server`，不要启动 Caddy；新增独立 site 文件，不覆盖已有站点
3. **Nginx 反代 502**：先看 `docker compose ... ps` 服务端是否运行；再 `curl http://127.0.0.1:8080/health`；然后看 `logs server`
4. **镜像拉取超时**：Docker Desktop 配代理或国内镜像源（`docker.m.daocloud.io` 等）；容器内编译源已在 Dockerfile 配好（腾讯云 apt + 阿里云 crates）；如果 Cargo 镜像返回 502/504，可用 `--build-arg CARGO_MIRROR=sparse+https://mirrors.ustc.edu.cn/crates.io-index/` 重试
5. **Docker 构建失败在运行阶段 apt / cert**：确保使用最新 `deploy/server.Dockerfile`（运行阶段从 builder 拷贝 CA 证书，不再执行 apt-get）
6. **服务端启动日志「对象存储:未连接」**：MinIO 首次启动较慢，稍等后 `restart server`
7. **服务端日志出现 SMTP 未配置警告**：只是「忘记密码」邮件发不出去；在 `deploy/.env.prod` 填 `SMTP_*` 后 `restart server`

### 登录 / 注册 / 找回密码

8. **默认账号登录失败**：默认账号需要首次部署时在 `deploy/.env.prod` 设置 `DEFAULT_ACCOUNT_PASSWORD`（至少 6 位）；用户名默认为 `grainever`；若未设置密码则不会创建默认账号，可用邀请制注册或手动创建账号；登录连续失败 10 次会锁定 15 分钟（可清理 `login_attempts` 表）
9. **新邮箱登录提示「账号或密码不正确」**：白名单只是允许注册，必须先在「注册账号」Tab 完成注册；已绑定默认账号的邮箱不能重复注册
10. **忘记密码提示未配置 SMTP**：配置平台 SMTP（授权码）并重启 server；开发模式 `AUTH_DEV_MODE=true` 会直接回显验证码
11. **证书自动续期失败**：检查各 server 块中 `/.well-known/acme-challenge/` 配置、80 端口不要 server 级强制跳转、`certbot renew --dry-run` 和 `reload-nginx.sh` 权限

### 客户端 / 其他

12. **桌面端 401 / 要求登录**：确认服务器地址为 `https://你的域名`；公网模式未登录会自动进入全屏登录页
13. **切换过公网服务器后本地打不开**：登录页「服务器 → 修改」改回 `http://127.0.0.1:8080`
14. **图片/头像加载失败**：确认已登录；附件 URL 会自动带 `?token=` 且服务端校验归属
15. **公网跨域报错**：检查 `CORS_ORIGINS`；Tauri 桌面端来源自动允许
16. **调度时间不对 / 昨日重温、今日小笺到点没出现**：确认 `deploy/docker-compose.prod.yml` 中 server 的 `TZ=Asia/Shanghai` 已生效（重新上传 compose 并重建 server）；用 `exec server date` 确认输出 CST，并检查 `.env.prod` 是否显式写了 `TZ=UTC`。另外昨日重温只从昨天新增的非私密「知识 / 随想」碎片生成，日志 `items=0` 表示昨天没有可重温内容
17. **桌面端打包 DMG**：见 [docs/RELEASE.md](RELEASE.md)；正式对外发布还需 macOS 签名/公证和自动更新配置

### 微信消息源相关

18. **点击「生成绑定码」返回 404**：线上服务端还是旧镜像，重新构建 / 导入包含 `0033_wechat_bindings.sql` 的镜像并重建 `server`；新接口未登录时应返回 `401` 而不是 `404`
19. **发了绑定码但绑定列表没有变化**：绑定码只对生成它的同一通道有效（测试号和个人订阅号独立），需用要绑定的微信给对应公众号发送 `绑定 XXXX-XXXX`（10 分钟有效、只能使用一次）。查看微信里公众号的具体回复：
    - `绑定成功！...` → 回桌面端点「重新读取」
    - `绑定码无效 / 已过期 / 已使用` → 重新生成并在 10 分钟内发送
    - `请发送：绑定 绑定码...` → 少了 `绑定` 或格式不对，直接复制粘贴完整内容
    - `已收到，拾穗正在...` → 消息未识别为绑定命令或发到了另一个通道
    - 完全没有回复 → 查服务器日志 `[微信]`，确认消息到了对应回调
20. **微信消息进了错误的拾穗账号**：服务端按 `(channel, openid)` 查 `wechat_bindings`；确认该微信已绑定当前账号，公众号里发送 `解绑` 后到正确账号重新生成绑定码绑定。通道还没有任何绑定微信时，未绑定发送者会沿用配置归属账号接收，完成第一个绑定后改为只接收已绑定微信


## 移动端网页版 / PWA（iOS 零成本入口）

移动端支持导出为网页版并部署到 `/m/`，iPhone Safari 可直接使用并「添加到主屏幕」。

构建：

```bash
./scripts/build-mobile-web.sh
# 产物：apps/mobile/dist-web/
```

上传到服务器：

```bash
ssh root@<服务器IP> "mkdir -p /opt/GrainEver/m"
scp -r apps/mobile/dist-web/* root@<服务器IP>:/opt/GrainEver/m/
```

在 Nginx 站点配置（如 `/etc/nginx/sites-enabled/grainever` 的 server 块）增加：

```nginx
location = /m { return 301 /m/; }
location ^~ /m/ {
    root /opt/GrainEver;
    index index.html;
    try_files $uri $uri/ /m/index.html;
}
location ^~ /m/_expo/ {
    root /opt/GrainEver;
    expires 30d;
    add_header Cache-Control "public, immutable";
}
```

然后 `nginx -t && nginx -s reload`，访问 `https://你的域名/m/` 即可。

说明：
- `scripts/build-mobile-web.sh` 默认使用 `EXPO_PUBLIC_API_BASE=https://grainever.huggingbe.cn`；
- Service Worker 只缓存 `/m/` 下的静态资源，不缓存 `/api/` 数据；
- iOS 添加到主屏幕后以 standalone 模式运行，远程推送在 iOS 网页版不可用（本地使用不受影响）。
