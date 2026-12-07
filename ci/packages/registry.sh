#!/usr/bin/env bash
# Starts a throwaway npm registry for package validation and writes an npm user config that can
# publish to it. Usage: registry.sh <npmrc path>
set -euo pipefail

npmrc="$1"
registry="http://localhost:4873"
config="$(cd "$(dirname "$0")" && pwd)/verdaccio.yaml"

docker rm --force ryot-package-registry >/dev/null 2>&1 || true
docker run --quiet --detach --name ryot-package-registry --publish 4873:4873 \
	--volume "$config:/verdaccio/conf/config.yaml:ro" verdaccio/verdaccio:6.11.4 >/dev/null

for attempt in {1..60}; do
	if curl --silent --fail "$registry/-/ping" >/dev/null; then
		break
	fi
	if [[ "$attempt" == 60 ]]; then
		docker logs ryot-package-registry >&2
		echo "The package registry did not start." >&2
		exit 1
	fi
	sleep 1
done

token=$(curl --silent --fail --request PUT --header "content-type: application/json" \
	--data '{"name":"ci","password":"ci-password"}' "$registry/-/user/org.couchdb.user:ci" | jq --raw-output .token)
printf '//localhost:4873/:_authToken=%s\n' "$token" >"$npmrc"
echo "Registry $registry is ready; npm config written to $npmrc."
