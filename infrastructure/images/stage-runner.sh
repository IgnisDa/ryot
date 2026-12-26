#!/usr/bin/env bash
set -euo pipefail

# Runs in the CI toolchain image: builds the release artifacts with Turbo and lays them out as the
# root Dockerfile's build context.
stage="${1:?Supply the staging directory}"
RYOT_BUILD_TARGET="$(bun -e 'console.log(process.platform, process.arch, Bun.revision)')" \
    bun turbo run '@ryot-io/server#build:production' '@ryot-io/kernel-client#build'
bun run --cwd apps/server assemble

rm -rf "$stage"
mkdir -p "$stage/home/src"
cp -R kernel/sandbox/dist "$stage/sandbox"
cp kernel/sandbox/native/provision.sh "$stage/sandbox/provision.sh"
cp -R kernel/backend/src/drizzle "$stage/home/src/drizzle"
cp -R kernel/client/dist "$stage/home/client"
bun kernel/client/tooling/compress-assets.ts "$stage/home/client/assets"
cp -R apps/server/build/production "$stage/home/dist"
cp -R apps/server/plugins "$stage/home/plugins"
cp apps/server/release-notes.json "$stage/home/release-notes.json"

bash apps/compiler/stage.sh "$stage"
