# Server assembly

The server composes kernel features and shipped plugin artifacts. Shipped system plugins install
from their archives' prebuilt caches, so boot compiles nothing; private plugins and agent
scripts compile on demand through their feature-owned compiler services and the sandbox.

`src/main.ts` starts the shipped server. `src/main.test-support.ts` starts the same server with the
[test-support operations](../../kernel/backend/src/modules/test-support/README.md) added; only the
e2e harness runs it, and no build includes it. Both share `src/startup.ts`.

The production build embeds the validated shipped archive index in the AOT server. Build the
server and assemble plugins from the same workspace artifacts. The archive format is unchanged.

The compiler workspace supplies the client and backend worker entry points.
Only the worker implementations stay external, so each process loads a single copy of Effect and the
shared protocol schemas. `@ryot-io/plugin-build` remains a runtime dependency, supplying the worker
implementations and SDK resolution. Workers type-check SDK sources from the image's production
install, so packages in that source closure declare the `@types/*` packages their source needs as
dependencies. `tooling/smoke-compiler-workers.ts` validates the built client page artifact graph and
compiles an agent SDK script through the backend worker, checking capability metadata and workspace
cleanup, and compiles a plugin package through the backend worker's package pool. CI mounts this check into the exported image and runs it before startup.

The build also emits the kernel's `plugin-validation-worker.js` entry point.
Its compiled-script audits load the same `rolldown` parser binding as the server, from the image's
production install. The smoke check also validates the kernel definition set through it.

`assemble` also writes `release-notes.json` from the repository's `releases/` directory using the
[in-app release format](../../packages/release-notes/README.md).
The image copies it beside `plugins/`, and the kernel's release-notes catalog reads it from
the working directory at startup to serve "What's new".
