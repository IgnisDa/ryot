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

- [Bun](https://bun.sh) at the version pinned by `packageManager` in the root `package.json`
- Git and Node.js with npm for the development tools and native dependencies
- [Rustup](https://rustup.rs) and a C/C++ toolchain for the sandbox. Install the channel pinned in
  `kernel/sandbox/native/rust-toolchain.toml` with the default profile, including rustfmt and Clippy.
- [Docker](https://www.docker.com) with Docker Compose

## Set up a development environment

Run these commands from the repository root with Docker running.

```bash
bun install --frozen-lockfile
bun run setup
bun dev
```

Open `http://localhost:3005`. The server builds the shipped plugins and rebuilds them when you
change them. The client and server run together. Use `bun dev:docs`, `bun dev:website` or
`bun dev:emails` to run a separate preview.

Setup checks prerequisites, creates `apps/server/.env` with a random administration token if
the file is missing, starts PostgreSQL and object storage, prepares the `ryot` bucket and generates
workspace sources. You can repeat setup without replacing an existing configuration.
Run `bun run doctor` to diagnose prerequisites without starting services or writing files.

Use `bun services:down` to stop the containers and retain their data. Run `bun services:up`
to restart them. The default ports are 5432 for PostgreSQL and 9000 and 9001 for RustFS.

### Optional: traces and metrics

Start the observability services and point the server at the collector:

```bash
docker compose -f infrastructure/development/docker-compose.yml --profile observability up -d
```

Then add `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` to `apps/server/.env`. Leave that
setting out when the collector is not running.

## Validate your changes

Use a Turbo filter for the workspace you are editing. For example, to check the client and
then run its unit tests, use these commands from the root.

```bash
bun turbo run check --filter=@ryot-io/kernel-client
bun turbo run test --filter=@ryot-io/kernel-client
```

Use `bun run fix` to apply lint fixes and formatting. Turbo prepares the required generated
sources for workspace commands. Run `bun run generate` to refresh them separately.

Before submitting, run `bun run check`, then rerun the tests for affected workspaces as
described in the root `AGENTS.md`. The full check includes repository-wide rules such as
message references, package metadata and import boundaries. Run `bun run check:repo` to
check those rules on their own.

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
