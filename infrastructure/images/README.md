# Image validation and publication

PR Validation and Main Publication share the build, catalog, chart, sandbox, and Kubernetes jobs.
Each job checks out the triggering commit supplied by GitHub. PR Validation uses the synthetic
merge commit. The build uploads each smoke-tested architecture as a single OCI archive named for
that revision. Validation and publication use those archives by digest.

## CI toolchain image

`toolchain.Dockerfile` builds `ryot-ci`, the one environment every job that needs Linux confinement,
Chromium, or the release image's build runs in: Bun, the pinned Rust toolchain with the sandbox
crate's dependencies prebuilt, Chromium with its system libraries for the `playwright-core` version
`bun.lock` resolves, and build tools. It contains no Ryot source, so source changes never rebuild
it. `toolchain-tag.sh` names it `ghcr.io/ignisda/ryot-ci:<digest>-<arch>` from a digest of
everything it is built from. The `ci-image` action pulls that tag when it is published and otherwise
builds it, from the pull request's Actions cache on pull requests.

Only Main Publication publishes the image, before it validates, so a pull request can never place
an image under a tag that trusted runs consume. A pull request that changes the toolchain builds it
once per architecture in its `toolchain` job, which saves the layers to the pull request's Actions
cache, and every later job in that run builds from those layers.

`run.sh` runs a command in the image against the checkout mounted at `/app`, as UID 1001 with the
host Docker socket for test containers. `--sandbox` first builds the sandbox and installs it at its
fixed root-owned paths with the same `provision.sh` the release image uses. `--root` runs the
command as root. The `ci-container` action sets up the Docker Hub mirror, loads the image, serves
the Turbo cache, and installs dependencies in the image; `RYOT_BUILD_IMAGE` keys the sandbox build
in the Turbo cache to the image, so builds made on runners and in different images never share
native binaries; every task passes it through, so Turbo runs nested in tasks, like the e2e
harness's, use the same key.
`run.sh` mounts `TEST_OUTPUT_DIR`, when set, as the container's temp directory so test logs outlive
the container; failed e2e shards upload it. With `ISOLATED_NETWORK` set, which the e2e test runs
use, the container runs outside the host network so Chromium does not see the interfaces test
containers add and remove. The Turbo cache server listens only on the runner's loopback, so those
runs reuse builds an earlier run on the host network restored into the checkout.

Locally, build the image with `docker buildx build -f infrastructure/images/toolchain.Dockerfile --build-arg
PLAYWRIGHT_VERSION=<version> --load -t ryot-ci .`, set `RYOT_CI_IMAGE=ryot-ci`, and use `run.sh` as
CI does. To build the release image, run `bash infrastructure/images/run.sh bash infrastructure/images/stage-runner.sh
tmp/runner-image`, then `docker build -f Dockerfile tmp/runner-image`.

## Docker Hub images

Runners share IP addresses, so anonymous Docker Hub pulls can exceed its per-address rate limit. The
`docker-hub-mirror` action points the runner's Docker daemon at `mirror.gcr.io`, Google's public
cache, and Docker falls back to Docker Hub for images the cache lacks. It needs no credentials, so
pull requests from forks use it too. Buildx builds run in their own BuildKit container and pull base
images from Docker Hub directly.

## Validation

Workspace checks and tests run on the runner, in three `RYOT_TEST_SHARD` jobs for tests. Once they
pass, `stage-runner.sh` builds the server, client, plugins and sandbox with Turbo in `ryot-ci`.
It then writes Brotli and gzip copies of the client's assets, which the server sends instead of
compressing them for every request; the native apps' builds have none.
The server's `build:production` task compiles TypeScript directly to Bun AOT on each native Linux
runner. The Turbo key includes the toolchain image, platform, architecture, Bun revision and release
version. The Dockerfile's `runtime` target contains the application and native parser binding.
CI verifies a fresh start and restart on this target. The default `production` target adds the
compiler workspace in one layer. Only this complete image is published. The image runs `dist/main.aot` and retains Bun to launch JavaScript workers.

Before upload, each runner loads the exported OCI archive. It mounts the compiler smoke program
read-only, checks the workers and linter without network access and runs the sandbox checks.
`bash tooling/repository/ci/benchmarks/image.sh ryot-image` starts the default command with disposable PostgreSQL
and waits for a healthy response from `/api/system/health` on first boot and restart over loopback. The workflow uploads
`server-debug-<sha>-<arch>` separately for 30 days. For a `compiled.js:line:column` stack frame,
use the matching `main.aot.map` with Node's `module.SourceMap.findEntry(line - 1, column - 1)`.
Worker stacks use the map named after their JavaScript file.

Integration tests then run in three shards per architecture and e2e in
eight amd64 shards, each in `ryot-ci` on the checkout, restoring the candidate's builds from the
Turbo cache. Each of the four operational tests also runs on a separate amd64 runner when e2e is
selected. When sandbox integration is selected, its Bun tests run on all three shards and its
Cargo suite runs on shard 1 of each architecture. Integration shard 1 also runs the sandbox
launcher suite as root. The website's e2e
tests run in `ryot-ci` too. Kubernetes acceptance runs on the amd64 candidate archive.

On pull requests, the Actions cache holds only what a later commit can reuse: Turbo task outputs,
served through `rharkor/caching-for-turbo`, and a changed toolchain image's layers. Candidate
archives move between jobs as artifacts. Pull request caches are visible only to that pull request,
and `PR Cache Cleanup` deletes them when it closes. Main Publication and other release workflows use
no caches.

## Production image benchmarks

The scheduled and manual performance workflow builds the same candidates on native AMD64 and ARM64.
It sums compressed OCI layer sizes and counts decompressed layer bytes, including tar metadata.
Each architecture gets three fresh databases. Each trial measures time from Docker start to health
on first boot and restart, startup and load CPU time, memory three seconds after restart, peak memory at restart readiness,
and peak memory across both boots and the load test. The server has two CPUs and 2 GiB of memory. PostgreSQL and the load
generator run in separate containers outside that limit.

From the repository root on Linux with Docker and cgroup v2, run
`bash tooling/repository/ci/benchmarks/image.sh ryot-image results.ndjson` once per trial. Four clients exercise
health, configuration and authenticated log listing for five seconds each after a warm-up request.
The report compares median throughput, p50/p95/p99 latency and resource measurements with the last
successful scheduled run for that architecture. A 20% drop in throughput or a 20% increase in other
image metrics flags a regression for investigation.

## Publication

Main Publication takes protected main pushes, protected release tags on main or a `release/v*`
maintenance branch, and manual runs on protected main. It promotes both architectures from the
current run. Release builds and publishers run with Actions caches disabled. The release tag run also
publishes the release notes, the chart, bundled extensions, and, for the newest release, the
documentation; see [releasing](../../tooling/repository/release/README.md).

Publish PR Preview runs on the protected default branch and accepts a PR number. It finds a
successful PR Validation run for the current same-repository PR and downloads both OCI archives
from that run by artifact ID. The workflow verifies archive integrity, rechecks the current merge
revision, and promotes the images to `ghcr.io/ignisda/ryot-preview:pr-<number>`. Preview code runs
during PR Validation. The publishing runner handles the archived images as data.

## Repository settings

- Use GitHub rulesets to require a pull request before merging to `main` and `release/v*` branches,
  and restrict matching release tag creation and updates to release maintainers.
- Require the `validate / Validation result` status check before merging to `main`. It fails when
  any validation job fails or is cancelled and passes when the plan skips a job.
- Publishing jobs log in to GHCR with the workflow token and request `packages: write`; they run
  only for protected refs. Grant this repository's Actions write access to the release, preview,
  and chart packages. Set the `DOCKER_TOKEN` secret for Docker Hub.
