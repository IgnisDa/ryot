# Plugin Archives

This package is the canonical deterministic archive reader and writer for system and private
plugins. An archive carries a plugin's authoring source tree and, optionally, the build cached from
it.

## Format

The writer emits `plugin.json` first, then the source tree under `source/`, then the optional cache
under `cache/`: `cache/source.json`, `cache/manifest.json`, compiled backend metadata and files,
compiled client metadata and files, then compiled message catalogs. Each group is sorted by
JavaScript code units. `plugin.json`, `cache/source.json` and `cache/manifest.json` are compact
JSON in JavaScript property enumeration order with one trailing newline. Readers accept valid JSON
whitespace. Compiled metadata remains tab-indented JSON. ZIP entries use epoch mtime, OS 0, and
deflate level 6.

`plugin.json` is `{"ryotRelease"}`, the Ryot release that built the archive, and it is the
archive's only compatibility marker: compiled backend metadata has no script format, and compiled
client metadata and its hash carry no client artifact versions. The reader takes the release of the
Ryot that will run the archive and checks the recorded one with `pluginManifestCompatibility` from
`@ryot-io/contract` before it reads anything else, so a newer archive fails with
`PluginArchiveRyotUpgradeRequired`, naming the release it needs, and an earlier major, or an
archive that records no release, with the `rebuild-required` reason. Tooling that reads archives
built in the same checkout passes `WORKSPACE_VERSION`.

`readPluginArchive` returns a `PluginArchive`: the release, the source tree, its `sourceHash`, and
the cache as a `PluginArchivePackage` when the archive has one. With `{ ignoreCache: true }` it skips
every `cache/**` entry without inflating, checking or returning it. `writePluginArchive` takes the
release, the source tree and an optional cache.

### Source

`source/<path>` entries hold the tree `@ryot-io/plugin-archive/source` defines (see Source Trees);
`source/manifest/plugin.ts` is required. A path the source policy rejects fails with
`source-invalid`.

### Cache

The cache is the build of the archive's source by the release `plugin.json` records. Servers use
it only for the system plugins shipped with them; they read every other archive with `ignoreCache`
and build it from its source.
`cache/source.json` is `{"sourceHash"}`, the `pluginSourceHash` of the source it was built from,
and `cache/manifest.json` is the built manifest, which records the same release. The reader rejects
a cache whose source hash or release disagrees with the archive, or that lacks either file, with
`cache-invalid`. It decodes the manifest with `upgradePluginManifest` and returns it with
`recordedManifest`, the manifest as the archive stores it, which servers persist and hash; the
writer takes a manifest already in the current shape and decodes it strictly.

Compiled script entry labels remain canonical `backend/**` or `shared/**` `.sandbox.ts` paths;
they identify authored entries. `cache/compiled-backend/metadata.json` lists one module per
manifest script, except a provider script, which has one module per declared operation, each labeled
with its entry and `operation`; entries are sorted by entry, then operation. Any other entry under
`cache/` is rejected. Canonical client file policy comes from `@ryot-io/plugin-client-contract`.

Compiled message catalogs (`CompiledCatalog` from `@ryot-io/i18n/catalog`) are stored as
`cache/messages/<locale>.json`, one compact JSON file per canonical BCP 47 locale, and the source
locale (`en`) is required. Readers validate locale paths and the catalog schema.
`decodePluginCatalogs` checks an untrusted catalog set: the catalog count, canonical locales, the
catalog schema and limits, the English catalog, and that no catalog defines a kernel common message
key. Writers and installation apply it, so installation never trusts an archive.

Executable JavaScript is validated as UTF-8 without changing its bytes or stripping a leading BOM.
Compiled client assets, including SVG, remain bytes and are not decoded as executable text.

## Source Trees

`@ryot-io/plugin-archive/source` defines a plugin's authoring source tree, `PluginSourceTree`:
canonical relative POSIX paths to bytes, without control characters. `pluginSourcePathIssue` admits `manifest/**/*.ts`, the
backend, shared and client sources that `isPluginSourceFile` admits, and the catalogs
`shared/messages/<locale>.json`. It rejects tests (`*.test.*`), test support (`*.test-support.*`),
anything under a `fixtures/` or `test-fixtures/` directory, and `shared/messages.generated.ts`.
`pluginSourceTreeIssues` also applies `PLUGIN_SOURCE_LIMITS` (file count, path, file and total
bytes). `pluginSourceHash` hashes a tree's paths and bytes in canonical order.

## Limits And Rejections

`PLUGIN_ARCHIVE_LIMITS` in `src/index.ts` defines entry counts, path bytes, compressed bytes, record
and manifest bytes, compiled backend/client bytes, metadata bounds, message catalog count and bytes,
and total decompressed bytes; `PLUGIN_SOURCE_LIMITS` bounds the source entries, whose bytes fail
with `source-bytes-exceeded`. The same bounds apply to every archive. Readers enforce compressed and decompressed limits while streaming and
terminate the active entry immediately on overflow. `PluginArchiveErrorReason` is the canonical set
of stable rejection reasons.
