# syntax=docker/dockerfile:1.7

FROM --platform=$BUILDPLATFORM node:20-alpine AS web-builder
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json tsconfig.node.json vite.config.ts tailwind.config.js postcss.config.js ./
COPY src ./src
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS go-builder
ARG TARGETOS=linux
ARG TARGETARCH
WORKDIR /build
COPY src-tauri/go-speedtest/go.mod ./
RUN CGO_ENABLED=0 go mod download || true
COPY src-tauri/go-speedtest/ ./
RUN CGO_ENABLED=0 go mod tidy \
 && CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w -buildid=" -o /out/cb-speedtest .

FROM --platform=$BUILDPLATFORM rust:1-bookworm AS rust-builder
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends \
      cmake \
      clang \
      gcc-aarch64-linux-gnu \
      g++-aarch64-linux-gnu \
      libc6-dev-arm64-cross \
      gcc-x86-64-linux-gnu \
      g++-x86-64-linux-gnu \
      libc6-dev-amd64-cross \
    && rm -rf /var/lib/apt/lists/*
RUN rustup target add x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu
WORKDIR /build
COPY src-tauri/Cargo.toml src-tauri/build.rs ./src-tauri/
COPY src-tauri/src ./src-tauri/src
RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) RUST_TARGET="x86_64-unknown-linux-gnu" ;; \
      arm64) RUST_TARGET="aarch64-unknown-linux-gnu" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=x86_64-linux-gnu-gcc; \
    export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc; \
    export CC_x86_64_unknown_linux_gnu=x86_64-linux-gnu-gcc; \
    export CXX_x86_64_unknown_linux_gnu=x86_64-linux-gnu-g++; \
    export CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc; \
    export CXX_aarch64_unknown_linux_gnu=aarch64-linux-gnu-g++; \
    cargo build \
      --manifest-path src-tauri/Cargo.toml \
      --release \
      --no-default-features \
      --target "${RUST_TARGET}" \
      --bin configbox-server; \
    mkdir -p /out; \
    cp "src-tauri/target/${RUST_TARGET}/release/configbox-server" /out/configbox-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      tzdata \
      gosu \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 configbox \
    && useradd --uid 10001 --gid 10001 --create-home --home-dir /home/configbox --shell /usr/sbin/nologin configbox \
    && mkdir -p /app/dist /data \
    && chown -R configbox:configbox /app /data

COPY --chmod=0755 --from=go-builder /out/cb-speedtest /usr/local/bin/cb-speedtest
COPY --chmod=0755 --from=rust-builder /out/configbox-server /usr/local/bin/configbox-server
COPY --chown=configbox:configbox --from=web-builder /build/dist /app/dist

RUN printf '%s\n' \
      '#!/bin/sh' \
      'set -eu' \
      'if [ "${1:-}" = "--healthcheck" ]; then' \
      '  exec /usr/local/bin/configbox-server --healthcheck' \
      'fi' \
      'DATA_DIR="${CONFIGBOX_DATA_DIR:-/data}"' \
      'mkdir -p "${DATA_DIR}"' \
      'if [ "$(id -u)" = "0" ]; then' \
      '  chown -R configbox:configbox "${DATA_DIR}"' \
      '  exec gosu configbox:configbox /usr/local/bin/configbox-server "$@"' \
      'fi' \
      'exec /usr/local/bin/configbox-server "$@"' \
      > /usr/local/bin/docker-entrypoint.sh \
    && chmod 0755 /usr/local/bin/docker-entrypoint.sh

ENV CONFIGBOX_HOST=0.0.0.0 \
    CONFIGBOX_PORT=17890 \
    CONFIGBOX_DATA_DIR=/data \
    CONFIGBOX_STATIC_DIR=/app/dist \
    CONFIGBOX_HELPER_BIN=/usr/local/bin/cb-speedtest

WORKDIR /app
VOLUME ["/data"]
EXPOSE 17890

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/configbox-server", "--healthcheck"]

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
