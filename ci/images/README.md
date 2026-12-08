# Image validation and publication

PR Validation and Main Publication share the build, catalog, chart, sandbox, and Kubernetes jobs.
Each job checks out the triggering commit supplied by GitHub. PR Validation uses the synthetic
merge commit. The build uploads each smoke-tested architecture as a single OCI archive named for
that revision. Validation and publication use those archives by digest.

Workspace tests run in three `RYOT_TEST_SHARD` jobs. Once checks and tests pass, candidate builds
and test images start together. One job per architecture builds the `sandbox-test` image (and, on
amd64, the `e2e` image), runs the launcher checks, and uploads the images as a zstd archive.
Integration tests then run in three shards per architecture and e2e in eight amd64 shards, each
loading that archive. `sandbox-run.sh` mounts `TEST_OUTPUT_DIR`, when set, as the container's temp
directory so test logs outlive the container; failed e2e shards upload it. With `ISOLATED_NETWORK`
set, which the e2e jobs use, the container runs outside the host network so Chromium does not see
the interfaces test containers add and remove; other runs share the host network and its Turbo
cache. Kubernetes acceptance runs on the amd64 candidate archive.

On pull requests, the Actions cache holds only what a later commit can reuse. Image builds export
the `ci-dependencies` target alone: the Rust toolchain and cooked crates and the pruned `bun
install` layers. Layers built from the full source change every commit and move between jobs as
artifacts instead. Jobs that run Turbo serve its remote cache from the Actions cache through
`rharkor/caching-for-turbo`, including inside the test containers, which share the runner's
network. Pull request caches are visible only to that pull request, and `PR Cache Cleanup` deletes
them when it closes. Main Publication and other release workflows use no caches.

Main Publication takes protected main pushes, protected release tags on main or a `release/v*`
maintenance branch, and manual runs on protected main. It promotes both architectures from the
current run. Release builds and publishers run with Actions caches disabled. The release tag run also
publishes the release notes, the chart, bundled extensions, and, for the newest release, the
documentation; see [releasing](../release/README.md).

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
