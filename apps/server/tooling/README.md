# Server Tooling

`build.ts` writes the native smoke fixtures to `dist/`, bundles `src/main.ts` and `prepare-sandbox-runtime.ts` there, and inlines
`RYOT_VERSION`. The root `bun run build` command resolves an explicit version or the Git description
before Turbo runs. Unversioned workspace builds and the development server use `WORKSPACE_VERSION`.

For a production build, run the following from the repository root on the target platform.

```sh
RYOT_BUILD_TARGET="$(bun -e 'console.log(process.platform, process.arch, Bun.revision)')" \
  bun turbo run build:production --filter=@ryot-io/server
```

`build/production/` becomes the image's `dist/` directory. It contains the runtime-free AOT server,
JavaScript workers and sandbox checks. Image staging moves the two compiler entry points to the compiler layer. `build/verification/` holds the AOT compiler smoke program
and `build/debug/` holds external source maps. Production and workspace builds can coexist.

`assemble.ts` copies the archives of the package IDs listed in `shipped-plugins.json` (resolved by `shipped-plugins.ts`), requires each to carry its prebuilt cache, verifies their client artifact
hashes, compiles the client runtime and kernel renderers, and writes `plugins/client-image.json`.
It also copies the canonical native executable, launcher, and snapshots to `sandboxd/`.
Run it with `bun run assemble` from `apps/server`; its output matches the `/home/ryot` image layout.
`shipped-plugins.integration.test.ts` compiles every shipped plugin's declared sandbox scripts from
source and loads them in the real sidecar.
`shipped-plugin-builds.integration.test.ts` builds every shipped plugin's source with the kernel's
`PluginSourceBuilder` and checks that it yields the archive `ryot plugin build --cache` wrote, byte
for byte.

`prepare-sandbox-runtime.ts` is bundled into `dist/prepare-sandbox-runtime.js`. CI runs it in the
built release image with no network. It loads the precompiled fixtures and executes real definitions through the supervisor and host-call
gate on all six trust × snapshot keys. It verifies alias identity and mediated host calls without
loading compiler workers. Linux uses the root-owned installation and separate sidecar UID; macOS
reports unconfined development. Run `bun turbo --filter=@ryot-io/server dev` from the repository
root. Turbo builds or restores dependency artifacts before server dev; `apps/server/dev.ts` assembles
artifacts, watches local changes, and restarts the server.

[Image CI](../../../infrastructure/images/README.md) archives each smoke-tested architecture image for the
checked-out commit. Release and preview workflows promote their respective validated images by digest. The website's Pro-key
verifier needs a runtime `UNKEY_PRO_VERIFICATION_KEY` scoped to verification in the Pro keyspace.
Deploy the verifier before publishing server images that use it.

`assistant-eval.ts` measures Ryo against a running server with real provider calls, so it is
kept out of CI. Create an API key for a dedicated account and run
`RYOT_EVAL_API_URL=http://localhost:<port>/api RYOT_EVAL_API_KEY=<key> bun run tooling/assistant-eval.ts`
from `apps/server`. When `SERVER_ASSISTANT_MODEL` and `SERVER_ASSISTANT_BASE_URL` are set (Bun also
loads them from `.env`), the script configures them, with the optional `SERVER_ASSISTANT_API_KEY` and
`SERVER_ASSISTANT_API`, as the account's own provider; otherwise the account's resolved provider is used. `RYOT_EVAL_ONLY` takes
comma-separated task names. Each task starts a conversation, approves every write, and checks the
turn status, the tools used, the capabilities it reached (a recorded write, or a read inside a
successful `execute`) and, for plugin tasks, whether the plugin is built or active. Ryo's guidance
activates a plugin once its build is tried, so only the task that asks to wait expects a built draft. Plugin names carry the run's tag, because a package ID stays taken once it exists. The script
prints a summary table and writes a JSON report with each answer to `tmp/`. Both include each task's
input and output tokens, summed from the conversation's recorded provider requests, and the share of
input tokens read from the provider's cache.
