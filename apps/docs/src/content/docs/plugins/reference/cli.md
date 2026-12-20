---
title: CLI
description: The ryot plugin build, ryot plugin push and ryot plugin messages commands, their flags, what a build validates, and the archive it writes.
sidebar:
  order: 9
---

The `ryot` CLI (package `@ryot-io/cli`) turns a plugin package into an installable archive or
pushes it to a Ryot server. It requires Bun 1.5.0 or newer and has three commands, `ryot plugin build`, `ryot plugin push` and
`ryot plugin messages`. Run them from the plugin package root, the directory that holds its
`package.json`.

```json title="package.json"
{ "scripts": { "build": "ryot plugin build", "messages": "ryot plugin messages" } }
```

The build reads the manifest from `manifest/plugin.ts` and fails when it is missing.

## `ryot plugin build`

Validates the plugin and writes a deterministic archive of its source.

| Flag              | Effect                                                                  |
| ----------------- | ----------------------------------------------------------------------- |
| `--output <path>` | Write the archive to this path instead of `dist/<publisher>/<name>.zip` |
| `--cache`         | Also store the checked build in the archive                             |
| `--watch`         | Build, then rebuild whenever authoring inputs change                    |
| `--skip-initial`  | With `--watch`, skip the first build and wait for the first change      |

### Build steps

A build stops at the first failing step and leaves any existing archive untouched.

1. **Messages.** Runs the [`ryot plugin messages`](#ryot-plugin-messages) step.
2. **Backend.** Compiles every `backend/**/*.sandbox.ts` entry, with the `shared/` sources it reaches,
   and derives the manifest's `scripts` section from the compiled entries.
3. **Manifest.** Compiles `manifest/plugin.ts` with its shared imports. Runs the compiled manifest
   and script modules locally in Bun and validates their declarations. The manifest schema rejects
   entries the build derives. The script declarations supply operations, providers, hooks,
   workflows, import sources, integration providers and folds from the script definitions (see
   [Script discovery](/plugins/reference/package-layout#script-discovery)).
4. **Manifest text.** Requires every manifest display text, including property schema labels, hints
   and choice labels and the search options schemas of compiled provider scripts, to name an English
   key whose arguments are exactly the declared ones: none, except
   [row text](/plugins/reference/manifest#captions) bindings.
5. **Client.** When the manifest declares `client`, requires every client export entry to live under
   `client/entries/`, then compiles `client/` and the `shared/` sources it reaches into a client
   artifact, type-checking imports of other plugins against each dependency's source (see
   [Dependency resolution](#dependency-resolution)).
6. **Lint.** Rejects any comment that suppresses a check (`eslint-disable`, `oxlint-disable`,
   `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`), then runs type-aware
   [`bun lint`](https://bun.com/docs/lint) over the `.ts` and `.tsx` sources in
   `manifest/`, `backend/`, `shared/` and `client/`, with the client compiler's TypeScript options,
   the SDK types and each dependency's sources. It reports the rules of hooks and missing effect
   dependencies, unhandled or misused promises (including `void` ones), `await` on values that are
   not promises, non-exhaustive `switch` statements over unions, components defined inside other
   components, unused variables not named with a leading `_`, and Bun's correctness rules. Each
   finding is a `lint` diagnostic named after its rule, such as `react-hooks/exhaustive-deps`. A lint
   that takes longer than 90 seconds fails with `lint-timeout`.
7. **Full manifest.** Validates the manifest together with its derived entries and `scripts`.
8. **Definitions.** Validates the plugin's definitions, declared queries, saved views and controls
   with the ingestion validator against the kernel baseline and the declared dependency closure.
9. **Archive.** Writes the archive.

Source discovery skips test files (any file whose name contains `.test.`), test support files
(`.test-support.`), anything under a `fixtures/` or `test-fixtures/` directory, and
`shared/messages.generated.ts`. `manifest/`, `backend/` and `shared/` contribute `.ts` files, and
`shared/messages/` its `<locale>.json` catalogs; `client/` contributes `.ts`, `.tsx`, `.css` and
supported asset files (`.svg`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.ico`, `.mp3`,
`.woff2`, `.wasm`). A failing build prints each problem as `file:line:column severity code: message`.

### Messages in the build

`ryot plugin build` leaves `shared/messages.generated.ts` out of the compiler sources and passes the
compiled English catalog to both compilers, which generate the builder themselves (see
[The generated builder](/plugins/reference/messages#the-generated-builder)). The compiled catalogs,
plus the generated `en-XA` pseudo-locale, are written into the archive.

### Dependency resolution

Manifest `dependencies` map importer-local aliases to `{ packageId, scope }`. Authored imports use
`@ryot-io/plugins/<alias>/<export>`; compilation replaces the alias with the exact scoped package
target. It does not install dependencies or select revisions.

- Each dependency resolves to an installed npm dependency of the importing package (from its
  `dependencies`, `devDependencies` or `peerDependencies`, found in `node_modules`) whose
  `manifest/plugin.ts` is a plugin manifest with the matching package ID.
- The CLI checks the dependency's package ID in its compiled manifest. Its declarations and client
  export types come from the same source snapshot.
- Dependencies of dependencies are resolved from each dependency's own package. The build fails
  if a scoped package resolves to different installed copies within the dependency closure.
- The CLI never downloads a dependency. The build fails when a declared dependency is not installed,
  so a private plugin you depend on must be installed in `node_modules` for `ryot plugin build` and
  `ryot plugin push --check`. A plain `ryot plugin push` compiles nothing locally: your server builds
  the plugin against the dependency's active version there (see
  [Dependencies](/plugins/reference/package-layout#dependencies)).
- A plugin that depends on a `user`-scope package is validated as a private plugin itself.

See [Dependencies](/plugins/reference/package-layout#dependencies) for the manifest side.

### Archive output

- The archive is written to `dist/<publisher>/<name>.zip` (from `metadata.packageId`) unless
  `--output` names another path. It is written to a temporary file first and then renamed into
  place.
- It contains the package's source files under `manifest/`, `backend/`, `shared/` and `client/`,
  without tests, fixtures or `shared/messages.generated.ts`.
- With `--cache` it also contains the build: the manifest (with derived `scripts`), compiled backend
  and client artifacts, and compiled message catalogs, recorded against the source's hash and the
  build's Ryot release. Servers use the cache only for the system plugins shipped with them.
- Installing or updating a private plugin builds the archive's source on the server with the same
  steps, compiling in the server's compiler workers and declaring in the sandbox. A failing build
  answers with the build's diagnostics.
- The archive is deterministic. See the
  [archive format](https://github.com/IgnisDa/ryot/blob/main/packages/plugin-archive/README.md) for
  entry order, limits and rejection reasons.
- Client artifacts record the imported package/export targets and a hash of the full client
  declaration. Archive validation rejects an artifact whose declaration hash differs from the
  manifest, even when its package ID and executable bytes are unchanged.

:::caution[What the checks prove]
These checks establish representation consistency, not compiler provenance or publisher
authenticity. A server builds private plugins from source itself and validates the structure and
hashes of a shipped system plugin's cache without recompiling.
:::

### Watch mode

`--watch` runs one build, then polls the package for changes and rebuilds in a fresh process.

- Watched inputs are `.ts` files (except `*.generated.ts`), catalogs under `shared/messages/`,
  client source and asset files, and `package.json`. `node_modules`, `dist` and the `--output` path
  are ignored.
- If the first build fails, watch mode exits. Pass `--skip-initial` to start watching without it.
- After a failed rebuild, the next poll retries until a build succeeds.

## `ryot plugin push`

Sends the package's source to a Ryot server, which builds it and installs it as your private
plugin, or updates the private plugin you already have with the same package ID.

| Flag             | Effect                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------- |
| `--server <url>` | The server's address, such as `https://ryot.example.com`. Defaults to `RYOT_SERVER_URL` |
| `--check`        | Run the build steps locally first, without writing an archive, and stop on failure      |

`RYOT_API_KEY` holds an [API key](/self-hosting/authentication#api-keys) of your account that
may **Allow changes without asking**. Pushing needs [Ryot Pro](/self-hosting/pro-key), like
installing a plugin.

- The CLI packs the source files a build archives, recording its own version as the Ryot release,
  and does not compile anything unless you pass `--check`. `--check` needs the plugin's
  dependencies installed, like `ryot plugin build`.
- The server builds the source with the [build steps](#build-steps) and validates it as it does
  for an install or update. A failing build prints each problem as
  `file:line:column severity code: message`, and the push exits with a non-zero status.
- Every plugin you push uses your account's publisher, the first part of its package ID. If your
  account has none yet, the push sets it to the one in the package ID. A push with another
  publisher fails with `publisher-mismatch`, and one reserved for Ryot's own or the server's system
  plugins with `publisher-reserved`.
- A new plugin starts with empty settings, so a plugin whose `configSchema` requires values fails
  validation; install it from **Settings → Plugins** once, then push updates. An update keeps the
  stored settings.
- A push that adds nothing the plugin can do and changes no stored data is active as soon as it
  succeeds, and so is a plugin's first push when it declares nothing that needs approval. Any other
  push waits until you approve it under **Waiting for approval** in **Settings → Plugins** (see
  [Approve a plugin's changes](/plugins/installing#approve-a-plugins-changes)); the plugin keeps
  running its current version until then, and a newer push replaces the waiting one. Pushing
  unchanged source keeps the current revision.
- On success the CLI prints the plugin's ID and the content hash of the pushed revision, followed by
  `waiting for approval in Ryot` when it waits.

## `ryot plugin messages`

Validates the message catalogs and writes the typed builder. Run it before type-checking plugin
sources; it works from a clean checkout, before kernel catalog generation.

1. Validates `shared/messages/<locale>.json` with the shared catalog validator from
   `@ryot-io/i18n`: the same rules and limits as kernel catalogs. `en` is required.
2. Scans the plugin's `.ts` and `.tsx` sources under `backend/`, `client/`, `manifest/` and
   `shared/`, skipping the files source discovery skips. Any quoted literal equal to a key counts
   as a use.
3. Fails on a `catalogMessage(...)` or `catalogRowText(...)` call whose first literal is not a key,
   on a key that nothing references, and on a catalog that defines one of the kernel's common message
   keys.
4. Writes the typed `catalogMessage` builder, and `catalogRowText` for row text, to
   `shared/messages.generated.ts`, rewriting it only when its contents change.

Generated modules are not committed. See [Messages and languages](/plugins/reference/messages) for
catalog format and key rules.
