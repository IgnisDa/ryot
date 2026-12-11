# Ryot CLI

Run commands from the plugin package root.

`ryot plugin build` reads the package's source tree (`manifest/`, `backend/`, `shared/` and
`client/`, under the policy of `@ryot-io/plugin-archive/source`), runs the message step below, and
builds the tree with `buildPluginSource` from `@ryot-io/plugin-build`. The CLI supplies the build's
ports: in-process backend and client compilers, a declarer that imports authored modules with
Bun and declares their default exports with `declarationFragment`, and dependency sources. The manifest entry is always
`manifest/plugin.ts`; `package.json` names only dependencies. Each dependency resolves to an
installed npm dependency of the importing package whose `manifest/plugin.ts` declares its package ID,
and is declared once. A plugin with a client is compiled against each direct dependency's declared
client exports and its source tree, read as the CLI reads the plugin's own. The CLI then validates the plugin's definitions, declared queries, saved views, and controls with the ingestion validator
against the kernel baseline and the declared dependency closure, reusing those declarations.
The build fails when a declared dependency is not installed; the CLI never fetches one, so a private
dependency that is not in `node_modules` fails `ryot plugin build` and `ryot plugin push --check`,
while a plain `ryot plugin push` builds against it on the server. Failures print the build's diagnostics
as `file:line:column severity code: message`. The build records the CLI's own installed package version as the manifest's `ryotRelease`, which
servers compare with their own release (see
[Match the Ryot version](../../apps/docs/src/content/docs/plugins/authoring/building-and-distributing.md#match-the-ryot-version));
in a checkout every workspace, and so every archive built there, has `0.0.0`. The build writes a
deterministic archive of the source tree to `dist/<publisher>/<name>.zip`; `--cache` also stores the
build it checked as the archive's cache, which servers use only for the system plugins shipped with
them. Servers build private plugins from the archive's source. Use `--output <path>` for an explicit filename or `--watch`
to rebuild after source changes.

Manifest `dependencies` map importer-local aliases to `{ packageId, scope }`. Authored client imports use `@ryot-io/plugins/<alias>/<export>` and type-check against the dependency's source. Compilation replaces the alias with the exact scoped package target; it does not install dependencies or select revisions.

Client artifacts record the imported package/export targets and a hash of the full client declaration. Archive validation rejects an artifact whose declaration hash differs from the manifest, even when its package ID and executable bytes are unchanged. These checks establish representation consistency, not compiler provenance or publisher authenticity.

## Push

`ryot plugin push` packs the same source tree as a source-only archive in memory, recording the
CLI's version as `ryotRelease`, and sends it to a server: it creates a temporary upload intent,
uploads the bytes to the intent's URL, then calls `POST /plugins/push` with the upload token. The
server builds the source and installs it as the caller's private plugin, or updates the caller's
private plugin with the same package ID (see
[Private installation](../../kernel/backend/src/modules/plugins/README.md#private-installation)).
A candidate that grows the plugin's authority or affects stored rows waits for approval in Ryot (see
[Activation approval](../../kernel/backend/src/modules/plugins/README.md#activation-approval)), and
the CLI says so after the plugin ID and content hash it prints.
The server address comes from `--server` or `RYOT_SERVER_URL` and the API key, sent as `x-api-key`,
from `RYOT_API_KEY`. `--check` first runs the `ryot plugin build` steps locally without writing an
archive and stops on their diagnostics. A failed push prints the server's `build-failed` or
`validation-failed` diagnostics in the build's format, or the failure's reason code, and exits
non-zero.

## Messages

`ryot plugin messages` compiles the source tree's catalogs with `compilePluginCatalogs` from
`@ryot-io/plugin-build`: it validates `shared/messages/<locale>.json` with the shared catalog validator
from `@ryot-io/i18n` (the same rules and limits as kernel catalogs; `en` is required) and scans the
tree's `.ts`/`.tsx` sources. Any quoted literal equal to a key counts as a use; a `catalogMessage(...)` or
`catalogRowText(...)` call whose first literal is not a key, and a key that nothing references, both fail. It then writes the typed
`catalogMessage` builder, and `catalogRowText` for row text, to `shared/messages.generated.ts`,
rewriting it only when its contents change.
Generated modules are not committed; run this step before type-checking plugin sources.
This command works from a clean checkout before kernel catalog generation.
`ryot plugin build` leaves the module out of the compiler sources and passes the compiled English
catalog to both compilers, which generate the builder themselves (see
[Messages](../../apps/docs/src/content/docs/plugins/reference/messages.md#the-generated-builder)).

`ryot plugin build` additionally requires every manifest display text, including property schema
labels, hints and choice labels and the search options schemas of compiled provider scripts, to
name an English key whose arguments are exactly the declared ones (none, except row text bindings), and writes the compiled catalogs, plus the generated `en-XA` pseudo-locale, into the
archive. Watch mode also rebuilds after catalog changes.
