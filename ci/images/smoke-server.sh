#!/usr/bin/env bash
set -euo pipefail

image="${1:?Supply the candidate image}"
database="$(docker run -d --network none -e POSTGRES_PASSWORD=postgres postgres:18-alpine)"
trap 'docker rm -fv ${server:+"$server"} "$database" >/dev/null' EXIT
docker exec "$database" timeout 60 sh -ec 'until pg_isready -q -h 127.0.0.1 -U postgres; do sleep 1; done'

server="$(docker run -d --network "container:$database" \
    -e DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres \
    -e SERVER_ADMIN_ACCESS_TOKEN=ci-admin-token-for-image-acceptance \
    -e FRONTEND_URL=http://localhost:8000 -e DISABLE_TELEMETRY=true "$image")"
if ! docker exec "$server" curl -fs --retry-connrefused --retry 120 --retry-delay 1 \
    --max-time 5 http://127.0.0.1:8000/api/system/health; then
    docker logs "$server"
    exit 1
fi
