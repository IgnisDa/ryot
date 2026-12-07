#!/usr/bin/env bash
set -euo pipefail

image="${1:?Supply the sandbox image}"
shift
socket=/var/run/docker.sock
socket_group="$(stat -L -c %g "$socket" 2>/dev/null || stat -L -f %g "$socket")"
# TEST_OUTPUT_DIR becomes the container's temp directory, where test logs land, so they outlive it.
output=()
if [[ -n "${TEST_OUTPUT_DIR:-}" ]]; then
	output=(--volume "$TEST_OUTPUT_DIR:$TEST_OUTPUT_DIR" --env "TMPDIR=$TEST_OUTPUT_DIR")
fi
# Chromium aborts in-flight requests with ERR_NETWORK_CHANGED whenever the network interfaces it sees
# change, and every container a test starts or stops adds or removes one on the host. Browser runs
# set ISOLATED_NETWORK so the container gets its own interfaces and reaches test containers through
# the host gateway; other runs share the host network, which also serves the Turbo cache.
if [[ -n "${ISOLATED_NETWORK:-}" ]]; then
	network=(--add-host host.docker.internal:host-gateway --env TESTCONTAINERS_HOST_OVERRIDE=host.docker.internal)
else
	network=(--network host --env TESTCONTAINERS_HOST_OVERRIDE=127.0.0.1)
fi

exec docker run --rm --user 1001:1001 --group-add "$socket_group" "${network[@]}" \
	--volume "$socket:$socket" --env RYOT_VERSION --env RYOT_TEST_SHARD \
	--env TURBO_API --env TURBO_TOKEN --env TURBO_TEAM --env E2E_TRACE_DIRECTORY ${output[@]+"${output[@]}"} \
	--workdir /app "$image" "$@"
