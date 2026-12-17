# Packages artifacts that ci/images/stage-runner.sh builds; the staging directory is the context.
FROM oven/bun:1.4.5-debian
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*
RUN --mount=type=bind,source=sandbox,target=/tmp/ryot-sandboxd \
    bash /tmp/ryot-sandboxd/provision.sh \
    /tmp/ryot-sandboxd/ryot-sandbox-launcher \
    /tmp/ryot-sandboxd/ryot-sandboxd \
    /tmp/ryot-sandboxd/snapshots
ENV FRONTEND_UMAMI_HOST_URL="https://umami.diptesh.me"
ENV FRONTEND_UMAMI_WEBSITE_ID="5ecd6915-d542-4fda-aa5f-70f09f04e2e0"
WORKDIR /home/ryot
RUN mkdir -p /home/ryot/logs /home/ryot/plugins /home/ryot/storage /home/ryot/tmp /home/ryot/work && \
    chown -R ryot-backend:ryot-backend /home/ryot/logs /home/ryot/plugins /home/ryot/storage /home/ryot/tmp /home/ryot/work
COPY --chown=ryot-backend:ryot-backend home/ ./
USER 1001:1001
ENV NODE_ENV=production
RUN bun dist/smoke-compiler-workers.js
CMD ["bun", "run", "dist/main.js"]
