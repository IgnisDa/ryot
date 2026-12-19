#!/usr/bin/env bash
set -euo pipefail

# Runs a command in the CI toolchain image against this checkout, as UID 1001 by default.
# --sandbox first installs the confined sandbox from this checkout's build, as production images do.
# --root runs the command as root.
image="${RYOT_CI_IMAGE:?Set RYOT_CI_IMAGE to the CI toolchain image}"
sandbox=false
runner=backend
while [[ "${1:-}" == --* ]]; do
	case "$1" in
		--sandbox) sandbox=true ;;
		--root) runner=root ;;
		*)
			printf 'unknown option: %s\n' "$1" >&2
			exit 64
			;;
	esac
	shift
done
# The daemon resolves the socket path, so read its group as the container will see it.
socket=/var/run/docker.sock
socket_group="$(docker run --rm --volume "$socket:$socket" --entrypoint stat "$image" -c %g "$socket")"
if [[ "$sandbox" == true ]]; then
	identity=(--user 0:0)
	set -- bash infrastructure/images/provision-sandbox.sh "$socket_group" "$runner" "$@"
elif [[ "$runner" == root ]]; then
	identity=(--user 0:0)
else
	identity=(--user 1001:1001 --group-add "$socket_group")
fi
# TEST_OUTPUT_DIR becomes the container's temp directory, where test logs land, so they outlive it.
output=()
if [[ -n "${TEST_OUTPUT_DIR:-}" ]]; then
	output=(--volume "$TEST_OUTPUT_DIR:$TEST_OUTPUT_DIR" --env "TMPDIR=$TEST_OUTPUT_DIR")
fi
# Chromium aborts in-flight requests with ERR_NETWORK_CHANGED whenever the network interfaces it sees
# change, and every container a test starts or stops adds or removes one on the host. Browser runs
# set ISOLATED_NETWORK so the container gets its own interfaces and reaches test containers through
# the host gateway. The Turbo cache server listens only on the host's loopback, so those runs read
# builds from the checkout's local cache, which an earlier run on the host network fills.
if [[ -n "${ISOLATED_NETWORK:-}" ]]; then
	network=(--add-host host.docker.internal:host-gateway --env TESTCONTAINERS_HOST_OVERRIDE=host.docker.internal)
else
	network=(--network host --env TESTCONTAINERS_HOST_OVERRIDE=127.0.0.1
		--env TURBO_API --env TURBO_TOKEN --env TURBO_TEAM)
fi

exec docker run --rm "${identity[@]}" "${network[@]}" \
	--volume "$socket:$socket" --volume "$PWD:/app" --workdir /app \
	--env RYOT_BUILD_IMAGE="$image" --env RYOT_VERSION --env RYOT_TEST_SHARD \
	--env E2E_TRACE_DIRECTORY ${output[@]+"${output[@]}"} \
	"$image" "$@"
