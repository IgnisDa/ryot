#!/usr/bin/env bash
set -euo pipefail

# Names the CI toolchain image for this machine's architecture by a digest of everything it is built
# from, so an unchanged toolchain is pulled instead of rebuilt.
case "$(uname -m)" in
	x86_64 | amd64) arch=amd64 ;;
	aarch64 | arm64) arch=arm64 ;;
	*)
		printf 'unsupported architecture: %s\n' "$(uname -m)" >&2
		exit 1
		;;
esac
playwright="$(sed -nE 's/^ *"playwright-core": \["playwright-core@([^"]+)".*/\1/p' bun.lock)"
if [[ -z "$playwright" ]]; then
	printf '%s\n' 'bun.lock resolves no playwright-core version' >&2
	exit 1
fi
digest="$(
	{
		cat infrastructure/images/toolchain.Dockerfile infrastructure/images/toolchain.Dockerfile.dockerignore \
			kernel/sandbox/native/Cargo.toml kernel/sandbox/native/Cargo.lock \
			kernel/sandbox/native/rust-toolchain.toml
		printf 'playwright-core=%s\n' "$playwright"
	} | shasum -a 256 | cut -c1-16
)"
printf 'key=ryot-ci-%s-%s\nimage=ghcr.io/ignisda/ryot-ci:%s-%s\nplaywright=%s\n' \
	"$digest" "$arch" "$digest" "$arch" "$playwright"
