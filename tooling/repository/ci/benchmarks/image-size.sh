#!/usr/bin/env bash
set -euo pipefail

archive="${1:?Supply the OCI archive}"
manifest="$(skopeo inspect --raw "oci-archive:$archive")"
compressed="$(jq -er '[.layers[].size] | add' <<<"$manifest")"
mapfile -t layers < <(jq -r '.layers[].digest | "blobs/" + sub(":"; "/")' <<<"$manifest")
unpacked="$(tar -xOf "$archive" "${layers[@]}" | gzip -dc | wc -c)"
jq -cn --argjson compressed "$compressed" --argjson unpacked "$unpacked" \
    '[{compressedBytes:$compressed,unpackedBytes:$unpacked}]'
