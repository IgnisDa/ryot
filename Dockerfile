# infrastructure/images/stage-runner.sh prepares the build context.
FROM oven/bun:1.5.0-debian
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*
RUN --mount=type=bind,source=sandbox,target=/tmp/ryot-sandboxd \
    bash /tmp/ryot-sandboxd/provision.sh \
    /tmp/ryot-sandboxd/ryot-sandbox-launcher \
    /tmp/ryot-sandboxd/ryot-sandboxd \
    /tmp/ryot-sandboxd/snapshots
ENV UMAMI_HOST_URL="https://umami.diptesh.me"
ENV UMAMI_WEBSITE_ID="5ecd6915-d542-4fda-aa5f-70f09f04e2e0"
WORKDIR /home/ryot
RUN mkdir -p /home/ryot/logs /home/ryot/plugins /home/ryot/storage /home/ryot/tmp /home/ryot/work && \
    chown -R ryot-backend:ryot-backend /home/ryot/logs /home/ryot/plugins /home/ryot/storage /home/ryot/tmp /home/ryot/work
COPY --chown=ryot-backend:ryot-backend home/ ./
USER 1001:1001
ENV NODE_ENV=production
# Workers need the Bun executable and resolve their files beside the on-disk bundle.
RUN set -eu; \
    for entry in smoke-compiler-workers main; do \
        bun compile "dist/$entry.js" --outfile "dist/$entry.aot" \
            --no-compile-runtime --aot-allow-code-from-disk \
            --define 'import.meta.dir="/home/ryot/dist"' \
            --define "import.meta.url=\"file:///home/ryot/dist/$entry.js\""; \
    done; \
    bun --aot-program-file dist/smoke-compiler-workers.aot; \
    rm dist/smoke-compiler-workers.aot
CMD ["bun", "--aot-program-file", "dist/main.aot"]
