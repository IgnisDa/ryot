#!/usr/bin/env bash
set -euo pipefail

image="${1:?Supply the sandbox image}"
shift
socket=/var/run/docker.sock
socket_group="$(stat -L -c %g "$socket" 2>/dev/null || stat -L -f %g "$socket")"

exec docker run --rm --user 1001:1001 --group-add "$socket_group" --network host \
	--volume "$socket:$socket" --env TESTCONTAINERS_HOST_OVERRIDE=127.0.0.1 --env RYOT_VERSION --env RYOT_TEST_SHARD \
	--env TURBO_API --env TURBO_TOKEN --env TURBO_TEAM \
	--workdir /app "$image" "$@"
