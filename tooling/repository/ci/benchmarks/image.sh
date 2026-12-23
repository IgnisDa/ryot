#!/usr/bin/env bash
set -euo pipefail

image="${1:?Supply the candidate image}"
database="$(docker run -d --network none -e POSTGRES_PASSWORD=postgres postgres:18-alpine)"
trap 'docker rm -fv ${server:+"$server"} "$database" >/dev/null' EXIT
docker exec "$database" timeout 60 sh -ec 'until pg_isready -q -h 127.0.0.1 -U postgres; do sleep 1; done'

server="$(docker create --network "container:$database" --cpus 2 --memory 2g \
    -e DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres \
    -e SERVER_ADMIN_ACCESS_TOKEN=ci-admin-token-for-image-acceptance \
    -e FRONTEND_URL=http://localhost:8000 -e DISABLE_TELEMETRY=true "$image")"

start_server() {
    local start
    start="$(python3 -c 'import time; print(time.time_ns())')"
    docker start "$server" >/dev/null
    if ! docker exec "$server" timeout 120 sh -ec '
        until curl -fs --max-time 3 http://127.0.0.1:8000/api/system/health | grep -q "\"status\":\"healthy\""; do sleep 0.1; done
    '; then
        docker logs "$server" >&2
        exit 1
    fi
    python3 -c "import time; print((time.time_ns() - $start) // 1000000)"
}

cpu_usec() {
    docker exec "$server" cat /sys/fs/cgroup/cpu.stat | awk '$1=="usage_usec" {print $2}'
}

cold="$(start_server)"
if [[ $# == 1 ]]; then
    docker stop "$server" >/dev/null
    warm="$(start_server)"
    echo "Fresh database ready in $cold ms, restart ready in $warm ms"
    exit 0
fi
startup_cpu="$(cpu_usec)"
cold_peak="$(docker exec "$server" cat /sys/fs/cgroup/memory.peak)"
docker stop "$server" >/dev/null
warm="$(start_server)"
restart_peak="$(docker exec "$server" cat /sys/fs/cgroup/memory.peak)"
sleep 3
idle="$(docker exec "$server" cat /sys/fs/cgroup/memory.current)"
before="$(cpu_usec)"
load="$(docker run --rm -i --network "container:$database" --entrypoint bun "$image" - <tooling/repository/ci/benchmarks/image-load.ts)"
after="$(cpu_usec)"
peak="$(docker exec "$server" cat /sys/fs/cgroup/memory.peak)"
jq -cn --argjson load "$load" --argjson cold "$cold" --argjson warm "$warm" \
    --argjson restartPeak "$restart_peak" --argjson idle "$idle" --argjson peak "$peak" --argjson coldPeak "$cold_peak" \
    --argjson startupCpu "$startup_cpu" --argjson loadCpu "$((after - before))" \
    '{coldMs:$cold,warmMs:$warm,restartPeakBytes:$restartPeak,idleBytes:$idle,peakBytes:([$coldPeak,$peak]|max),
      startupCpuMs:($startupCpu/1000),loadCpuMs:($loadCpu/1000),load:$load}' >>"$2"
