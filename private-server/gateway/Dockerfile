# syntax=docker/dockerfile:1.7
#
# Hebrow Gateway — multi-stage build for Koyeb / Fly.io / Render / any Docker host.
# Build context: private-server/gateway
#
#   docker build -t hebrow-gateway private-server/gateway
#   docker run --rm -p 8080:8080 --env-file private-server/.env hebrow-gateway
#
# PocketBase stays separate (PikaPods or the Compose stack in private-server/).

FROM rust:1.100-slim-bookworm AS builder
WORKDIR /usr/src/hebrow-gateway

# ring/rustls need a C toolchain; ca-certificates is harmless at build time.
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml Cargo.lock ./

# Build dependencies against a stub so source-only changes reuse the cache.
RUN mkdir -p src \
    && printf 'fn main() {}\n' > src/main.rs \
    && cargo build --release --locked

COPY src ./src
RUN touch src/main.rs \
    && cargo build --release --locked

FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 hebrow \
    && useradd --system --uid 10001 --gid hebrow \
        --home-dir /nonexistent --shell /usr/sbin/nologin hebrow

COPY --from=builder /usr/src/hebrow-gateway/target/release/hebrow-gateway /usr/local/bin/hebrow-gateway

USER 10001:10001
EXPOSE 8080
ENV PORT=8080 \
    RUST_LOG=hebrow_gateway=info,tower_http=info
STOPSIGNAL SIGTERM

ENTRYPOINT ["/usr/local/bin/hebrow-gateway"]
