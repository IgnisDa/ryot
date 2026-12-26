#!/usr/bin/env bash
set -euo pipefail

stage="${1:?Supply the staging directory}"
pruned="$stage/pruned"
compiler="$stage/compiler"
bun turbo prune @ryot-io/compiler --docker --out-dir "$pruned"
(
    cd "$pruned/json"
    bun install --linker hoisted --filter @ryot-io/compiler --production --frozen-lockfile
)
mkdir -p "$stage/runtime/@rolldown" "$compiler/dist"
mv "$pruned/json/node_modules" "$compiler/node_modules"
modules="$compiler/node_modules"
mv "$modules"/@rolldown/binding-linux-*-gnu "$stage/runtime/@rolldown/"
rm -f "$modules/@ryot-io/compiler"
rm -rf "$modules/effect/src"
find "$modules" -type f -name '*.map' -delete
mv "$pruned/full/packages" "$compiler/packages"
cp -R packages/kernel-messages/dist "$compiler/packages/kernel-messages/dist"
cp -R packages/brand/dist "$compiler/packages/brand/dist"
mv "$stage/home/dist/"plugin-*-compiler-worker.js "$compiler/dist/"
rm -rf "$pruned"
