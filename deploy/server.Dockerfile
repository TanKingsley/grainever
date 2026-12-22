# syntax=docker/dockerfile:1
FROM rust:1-bookworm AS builder
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends pkg-config libssl-dev ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock ./
COPY apps/server ./apps/server
# workspace 声明了桌面壳成员，构建服务端时也需要其 manifest 存在
COPY apps/desktop/src-tauri/Cargo.toml ./apps/desktop/src-tauri/Cargo.toml
COPY apps/desktop/src-tauri/build.rs ./apps/desktop/src-tauri/build.rs
RUN mkdir -p apps/desktop/src-tauri/src \
    && printf 'fn main() {}\n' > apps/desktop/src-tauri/src/main.rs \
    && printf '' > apps/desktop/src-tauri/src/lib.rs
RUN cargo build --release -p grainever-server

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/target/release/grainever-server /usr/local/bin/grainever-server
ENV BIND_ADDR=0.0.0.0:8080
EXPOSE 8080
ENTRYPOINT ["grainever-server"]
