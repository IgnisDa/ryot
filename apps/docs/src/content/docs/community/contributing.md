---
title: Contributing
description: Set up a Ryot development environment, validate your changes, and submit a pull request.
sidebar:
  order: 2
---

:::note
Read the `AGENTS.md` files that apply to the code you change before you start. They contain the
project's editing rules.
:::

## Prerequisites

- [Bun](https://bun.sh)
- [Rust](https://rustup.rs), using the toolchain pinned in
  `kernel/sandbox/native/rust-toolchain.toml`
- [Docker](https://www.docker.com)

## Set up a development environment

1. Install dependencies:

   ```bash
   bun install
   ```

2. Start PostgreSQL and local S3-compatible storage:

   ```bash
   bun run docker:up
   ```

   This creates the `postgres` database and the local `ryot` storage bucket.

3. Create `apps/server/.env` with these settings:

   ```txt title="apps/server/.env"
   FILE_STORAGE_S3_BUCKET_NAME=ryot
   FRONTEND_URL=http://localhost:3005
   FILE_STORAGE_S3_URL=http://localhost:9000
   FILE_STORAGE_S3_ACCESS_KEY_ID=rustfsadmin
   FILE_STORAGE_S3_SECRET_ACCESS_KEY=rustfsadmin
   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
   SERVER_ADMIN_ACCESS_TOKEN=super-secret-token-that-should-be-changed
   ```

4. Start the server and the web app, each in its own terminal:

   ```bash
   bun turbo --filter=@ryot-io/server dev
   bun turbo --filter=@ryot-io/kernel-client dev
   ```

   Open `http://localhost:3005`. The server task also builds the shipped plugins and rebuilds them
   when you change them.

### Optional: traces and metrics

Start the observability services and point the server at the collector:

```bash
docker compose -f infrastructure/development/docker-compose.yml --profile observability up -d
```

Then add `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` to `apps/server/.env`. Leave that
setting out when the collector is not running.

## Validate your changes

Follow the validation steps in the root `AGENTS.md` before you submit: make the affected packages'
checks pass, then run their tests. At the end, `bun run check` must pass for the whole repository.

## Pull requests

Every pull request is checked automatically: CI builds the Linux image and runs the tests for the
parts of the repository your change touches. A maintainer can publish a preview image of your pull
request once these checks pass.

If your change is something people using, running or building on Ryot would notice, add a
release-note fragment as described in
[`.changes/README.md`](https://github.com/ignisda/ryot/blob/main/.changes/README.md). It becomes
part of the [changelog](/changelog). A maintainer labels the other pull requests `no-release-note`.

## Contributor License Agreement

External contributors must sign the
[Ryot Individual Contributor License Agreement](https://github.com/IgnisDa/ryot/blob/main/CLA.md)
before a pull request can be merged. CLA Assistant asks for an electronic signature on the pull
request.

Only submit work that you have the right to contribute. If an employer or someone else may own
rights in your contribution, get their permission first, and identify any third-party material and
its license in the pull request.
