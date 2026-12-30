FROM rust:1-bookworm AS builder
ARG APT_MIRROR=mirrors.tencent.com
ARG CARGO_MIRROR=sparse+https://mirrors.aliyun.com/crates.io-index/
ENV CARGO_REGISTRIES_CRATES_IO_PROTOCOL=sparse
ENV CARGO_NET_RETRY=5
ENV CARGO_HTTP_TIMEOUT=60
WORKDIR /app

# 国内网络下替换 Debian apt 源并配置 Cargo crates 镜像（可通过 --build-arg 覆盖）
RUN for f in /etc/apt/sources.list /etc/apt/sources.list.d/debian.sources; do \
        if [ -f "$f" ]; then sed -i "s|deb.debian.org|${APT_MIRROR}|g; s|security.debian.org|${APT_MIRROR}|g" "$f"; fi; \
    done \
    && apt-get update \
    && apt-get install -y --no-install-recommends pkg-config libssl-dev ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /usr/local/cargo \
    && printf '[source.crates-io]\nreplace-with = "mirror"\n[source.mirror]\nregistry = "%s"\n' "$CARGO_MIRROR" > /usr/local/cargo/config.toml

COPY Cargo.toml Cargo.lock ./
COPY apps/server/Cargo.toml ./apps/server/Cargo.toml
# workspace 声明了桌面壳成员，构建服务端时也需要其 manifest 存在
COPY apps/desktop/src-tauri/Cargo.toml ./apps/desktop/src-tauri/Cargo.toml
COPY apps/desktop/src-tauri/build.rs ./apps/desktop/src-tauri/build.rs
# 先用桩代码编译全部依赖并缓存这一层：后续只改 apps/server 源码时可以复用依赖产物
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    mkdir -p apps/server/src apps/desktop/src-tauri/src \
    && printf 'fn main() {}\n' > apps/server/src/main.rs \
    && printf 'fn main() {}\n' > apps/desktop/src-tauri/src/main.rs \
    && printf '' > apps/desktop/src-tauri/src/lib.rs \
    && cargo build --release -p grainever-server
COPY apps/server ./apps/server
# 清掉桩二进制对应的包产物（保留依赖产物），确保真实源码一定被重新编译
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    cargo clean -p grainever-server --release \
    && cargo build --release -p grainever-server \
    && cp target/release/grainever-server /app/grainever-server

FROM debian:bookworm-slim
# 默认按北京时间运行调度器（compose 里的 TZ 仍可覆盖）
ENV TZ=Asia/Shanghai
# 直接复用构建阶段的根证书，运行镜像无需再 apt-get（避免基础镜像没有 CA 证书导致 apt 校验失败）
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=builder /app/grainever-server /usr/local/bin/grainever-server
ENV BIND_ADDR=0.0.0.0:8080
EXPOSE 8080
ENTRYPOINT ["grainever-server"]
