# infrastructure/images/stage-runner.sh prepares the build context.
FROM oven/bun:1.5.0-debian AS runtime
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
COPY runtime/ ./node_modules/
COPY --chown=ryot-backend:ryot-backend home/ ./
USER 1001:1001
ENV NODE_ENV=production NODE_PATH=/home/ryot/node_modules
CMD ["bun", "--aot-program-file", "dist/main.aot"]

FROM runtime AS production
COPY --chown=ryot-backend:ryot-backend compiler/ ./
