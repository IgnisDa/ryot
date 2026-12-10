FROM oven/bun:1.4.5-debian AS bun

FROM rust:1.100.1-bookworm AS rust
RUN rustup component add rustfmt clippy

# Builds the sandbox crate's dependencies against a stub crate, so checkouts only compile the crate.
FROM rust AS sandbox-dependencies
ENV CARGO_TARGET_DIR=/opt/ryot-sandbox/target
WORKDIR /opt/ryot-sandbox
COPY kernel/sandbox/native/Cargo.toml kernel/sandbox/native/Cargo.lock kernel/sandbox/native/rust-toolchain.toml ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs && touch src/lib.rs && echo 'fn main() {}' > build.rs && \
    cargo build --release --locked && cargo build --tests --locked && \
    cargo clean --release --package ryot-sandboxd && cargo clean --package ryot-sandboxd

FROM rust AS toolchain
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bunx /usr/local/bun-node-fallback-bin/node /usr/local/bin/
RUN apt-get update && apt-get install -y --no-install-recommends build-essential ca-certificates git python3 && \
    rm -rf /var/lib/apt/lists/*
ARG PLAYWRIGHT_VERSION
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN bunx "playwright-core@${PLAYWRIGHT_VERSION}" install --with-deps chromium && chmod -R a+rX /ms-playwright && \
    rm -rf /root/.bun
COPY --from=sandbox-dependencies /usr/local/cargo /usr/local/cargo
# Checkouts run as UID 1001, so it owns the directories they write to.
COPY --from=sandbox-dependencies --chown=1001:1001 /opt/ryot-sandbox/target /opt/ryot-sandbox/target
RUN install -d -o 1001 -g 1001 /home/ci
ENV CARGO_TARGET_DIR=/opt/ryot-sandbox/target HOME=/home/ci
LABEL org.opencontainers.image.source=https://github.com/IgnisDa/ryot
WORKDIR /app
