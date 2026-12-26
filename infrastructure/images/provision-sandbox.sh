#!/usr/bin/env bash
set -euo pipefail

# Runs as root inside the CI toolchain image: builds the sandbox as UID 1001, installs it at the fixed
# root-owned paths, then runs the command as the requested runner, root or UID 1001 with the Docker
# socket's group.
socket_group="${1:?Supply the Docker socket group}"
runner="${2:?Supply the runner: root or backend}"
shift 2
backend=(setpriv --reuid=1001 --regid=1001 --groups="$socket_group" --)
"${backend[@]}" bun turbo run build --filter=@ryot-io/sandbox
bash kernel/sandbox/native/provision.sh \
	kernel/sandbox/dist/ryot-sandbox-launcher \
	kernel/sandbox/dist/ryot-sandboxd \
	kernel/sandbox/dist/snapshots
if [[ "$runner" == root ]]; then
	exec "$@"
fi
exec "${backend[@]}" "$@"
