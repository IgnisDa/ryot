FROM oven/bun:1.4.4-debian AS base
WORKDIR /app

FROM rust:1.93.1-bookworm AS rust-toolchain
RUN rustup component add rustfmt clippy

FROM rust-toolchain AS chef
RUN cargo install cargo-chef --locked --version 0.1.78

FROM chef AS planner
WORKDIR /app/kernel/sandbox/native
COPY kernel/sandbox/native/Cargo.toml kernel/sandbox/native/Cargo.lock kernel/sandbox/native/rust-toolchain.toml kernel/sandbox/native/build.rs ./
COPY kernel/sandbox/native/src ./src
COPY kernel/sandbox/native/tests ./tests
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS cook
WORKDIR /app/kernel/sandbox/native
COPY kernel/sandbox/native/rust-toolchain.toml ./
COPY --from=planner /app/kernel/sandbox/native/recipe.json recipe.json
RUN cargo chef cook --release --recipe-path recipe.json
RUN cargo chef cook --tests --recipe-path recipe.json

FROM base AS prepare
RUN apt-get update && apt-get install -y --no-install-recommends git && \
    rm -rf /var/lib/apt/lists/*
RUN --mount=type=bind,source=package.json,target=package.json \
    --mount=type=cache,target=/root/.bun/install/cache \
    bun install --global "turbo@$(bun -p 'require("./package.json").devDependencies.turbo')"
COPY . .
# Turbo applies .gitignore to task inputs only in a committed work tree, so later runs reuse builds.
RUN turbo prune @ryot-io/kernel-client @ryot-io/server @ryot-io/e2e --docker && \
    turbo prune @ryot-io/plugin-client-compiler @ryot-io/plugin-backend-compiler --docker --out-dir out/compilers && \
    cd out/full && git init --quiet && git add --all && \
    git -c user.name=ryot -c user.email=build@localhost commit --quiet --message "Pruned workspace"

FROM base AS dependencies
COPY --from=prepare /app/out/json/ .
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile

FROM dependencies AS builder-base
COPY --from=prepare /app/out/full/ .
COPY --from=prepare /app/tsconfig.options.json /app/bunfig.toml /app/.oxlintrc.json ./
COPY --from=prepare /app/ci/oxlint ./ci/oxlint
COPY --from=prepare /app/releases ./releases

# Test images run as UID 1001 and write under /app. Files enter owned by 1001 and later builds run
# as 1001, because a chown -R after the fact stores a second copy of every file it touches.
FROM chef AS backend-toolchain
COPY --from=base /usr/local/bin/bun /usr/local/bin/bunx /usr/local/bun-node-fallback-bin/node /usr/local/bin/
RUN apt-get update && apt-get install -y --no-install-recommends build-essential ca-certificates python3 && \
    rm -rf /var/lib/apt/lists/* && \
    install -d -o 1001 -g 1001 /app /app/kernel /app/kernel/sandbox
COPY --from=cook /usr/local/cargo /usr/local/cargo
COPY --from=cook --chown=1001:1001 /app/kernel/sandbox/native /app/kernel/sandbox/native

FROM backend-toolchain AS backend-builder
WORKDIR /app
COPY --from=builder-base --chown=1001:1001 /app/ ./
USER 1001:1001
ARG RYOT_VERSION="unknown"
RUN bun turbo --filter=@ryot-io/server build
RUN bun run --cwd apps/server assemble

FROM backend-builder AS sandbox-test
WORKDIR /app/kernel/sandbox/native
RUN cargo test --no-run
WORKDIR /app
USER 0
RUN bash /app/kernel/sandbox/native/provision.sh \
    /app/kernel/sandbox/dist/ryot-sandbox-launcher \
    /app/kernel/sandbox/dist/ryot-sandboxd \
    /app/kernel/sandbox/dist/snapshots
USER 1001:1001

FROM sandbox-test AS e2e
USER 0
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN cd /app/e2e && bun x playwright install --with-deps chromium && chmod -R a+rX /ms-playwright
USER 1001:1001

FROM builder-base AS client-builder
ARG RYOT_VERSION="unknown"
RUN bun turbo --filter=@ryot-io/kernel-client build

FROM base AS compiler-dependencies
COPY --from=prepare /app/out/compilers/json/ .
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --linker hoisted --filter @ryot-io/plugin-client-compiler --filter @ryot-io/plugin-backend-compiler --production --frozen-lockfile

FROM compiler-dependencies AS runtime-deps
COPY --from=prepare /app/out/compilers/full/packages ./packages
COPY --from=backend-builder /app/packages/kernel-messages/dist ./packages/kernel-messages/dist

# Builds only the layers later commits can reuse, so CI exports them alone to the Actions cache.
FROM scratch AS ci-dependencies
COPY --from=backend-toolchain /app/kernel/sandbox/native/recipe.json /backend-toolchain/
COPY --from=dependencies /app/package.json /dependencies/
COPY --from=compiler-dependencies /app/package.json /compiler-dependencies/

FROM base AS runner
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/*
RUN --mount=type=bind,from=backend-builder,source=/app/kernel/sandbox/dist,target=/tmp/ryot-sandboxd \
    --mount=type=bind,source=kernel/sandbox/native/provision.sh,target=/tmp/provision-sandboxd.sh \
    bash /tmp/provision-sandboxd.sh \
    /tmp/ryot-sandboxd/ryot-sandbox-launcher \
    /tmp/ryot-sandboxd/ryot-sandboxd \
    /tmp/ryot-sandboxd/snapshots
ENV FRONTEND_UMAMI_HOST_URL="https://umami.diptesh.me"
ENV FRONTEND_UMAMI_WEBSITE_ID="5ecd6915-d542-4fda-aa5f-70f09f04e2e0"
WORKDIR /home/ryot
RUN mkdir -p /home/ryot/logs /home/ryot/plugins /home/ryot/storage /home/ryot/tmp /home/ryot/work && \
    chown -R ryot-backend:ryot-backend /home/ryot/logs /home/ryot/plugins /home/ryot/storage /home/ryot/tmp /home/ryot/work
COPY --chown=ryot-backend:ryot-backend kernel/backend/src/drizzle ./src/drizzle
COPY --from=client-builder --chown=ryot-backend:ryot-backend /app/kernel/client/dist ./client
COPY --from=backend-builder --chown=ryot-backend:ryot-backend /app/apps/server/dist ./dist
COPY --from=backend-builder --chown=ryot-backend:ryot-backend /app/apps/server/plugins ./plugins
COPY --from=backend-builder --chown=ryot-backend:ryot-backend /app/apps/server/release-notes.json ./release-notes.json
COPY --from=runtime-deps --chown=ryot-backend:ryot-backend /app/node_modules ./node_modules
COPY --from=runtime-deps --chown=ryot-backend:ryot-backend /app/packages ./packages
USER 1001:1001
ENV NODE_ENV=production
RUN bun dist/smoke-compiler-workers.js
CMD ["bun", "run", "dist/main.js"]
