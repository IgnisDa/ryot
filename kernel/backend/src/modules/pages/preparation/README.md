# Client pages and compositions

Client-page preparation resolves a saved view, plugin route, or entity against the current authorized
catalog. Preparation and freshness use the same read-only home and route selection. Preparation
reuses an immutable composition by key and materializes it on a miss; freshness only finds an
existing composition. A hit does not rematerialize artifacts or rebuild the manifest. Preparation
does not compile plugin source.

Dependency aliases belong to the importing manifest. Compiled imports carry scoped package IDs
and export names; graph preparation checks their declarations, exact targets, exports, and cycles.
Composition maps and contributor bindings use local plugin IDs, never metadata names or slugs.
The composition identity stores the selected module's exact specifier and binding. Composition
validates that reference against the declared exports.
Page context carries each contributor's package ID, local ID, revision, and installation. These
nonsecret bindings support explicit SDK recipe selection in a shared realm, not module isolation.

A kernel renderer definition with `analyticsSections: true` (the Analytics renderer) requests the
visible, ready plugins' declarative analytics sections; only page compositions carry them.
Each stable local section slug is bound to its exact plugin owner and typed export. Its dependency
closure uses the same scoped package graph as ordinary pages, including private dependencies.
Each closure resolves independently and joins the contributor graph only when it resolves
completely; unavailable section artifacts or dependencies produce an unavailable section. Other sections remain executable. The composition identity
includes the ordered registrations and their closures; catalog changes therefore use the ordinary
freshness/reload path. The client document omits server-only ordering and closures. Section modules
and styles load on demand, with private artifacts warmed while their grants are valid. The renderer mounts only its selected section.

Plugin routes use `/p/<publisher>/<name>`. Saved views use `/v/c/<id>`, `/v/k/<slug>`, or
`/v/p/<publisher>/<name>/<slug>` according to their tagged reference. Quarantine removes executable
contributors; freshness checks never replace them with another package.

Saved-view preparation reads `user_saved_view_effective`: custom views are user-owned rows,
while built-in content comes from current definitions and optional per-user visibility and
order overrides. The effective definition and override revision participate in freshness
checks without copying built-in content into every account.

A composition combines compiled client artifacts (shared runtime, kernel renderers, and plugin
modules) with an immutable, content-addressed manifest. The manifest records the import map's file
references, bootstrap, selected page or route exports, and automatic presentation registry. Shared
runtime files retain the same artifact URLs across compositions; modules are not copied into each
composition. See [page bundles](../bundles/README.md) for the install trust boundary,
image-hash visibility rule, and static-file serving policy.

`POST /api/pages/prepare` returns page context, identity, and composition hash and versions.
`POST /api/pages/document` takes a prepared identity and repeats the freshness resolution
for the authenticated user. It generates the document from the composition that resolution
selects, never from a client-sent hash alone, and answers a stale or unauthorized identity with
`ClientPageDocumentStale`. The document is structured data: title, import map, preload plan,
composition metadata, page descriptor, and bootstrap URL. The client renders it into a sandboxed
`srcdoc` iframe, so no capability URL is ever a frame's document URL. Successful files at
`/api/page-bundles/:artifactHash/:accessKey/*` are immutable with a public cache for image-owned
hashes and a private cache for capability-protected hashes. All compiled code uses this one asset
route, independent of plugin ownership. Each document request issues reusable 15-minute artifact
grants for private hashes; preparation issues none.

Eager code is preloaded in the document. The public runtime preloads the bootstrap, SDK modules
statically imported by eager artifacts, and their static dependencies. The compiler records these
imports on the immutable artifact files. Public automatic-presentation-only artifacts load on
demand. Authorized automatic-presentation artifacts are warmed while the grants are valid, but their
presentations are evaluated only on demand. The client retains up to three iframe runtimes keyed by
`compositionHash`. When a prepared page uses an existing composition, a document message replaces
its page context and remounts the page tree without recreating the iframe, bridge, or SDK runtime.

Saved-view page contexts carry authored stored query documents. Preparation passes the persisted
shape through; it neither binds parameters nor manufactures executable limits. Data requests and
describe resolve those documents by reference at the server execution boundary.

Plugin draft targets carry a `PluginDraftIdentity` and a route `path`. Preparation resolves the owner's
workspace build through `PluginRuntimeResolver.findDraftPlugin` while it is still the build of that
draft revision, and otherwise fails with `plugin-draft-stale`. The build replaces its plugin in the
available-plugin graph, as a ready user plugin, before it was ever activated too; its contributor
carries the user's installation, or none. Draft frames have no operation targets and are read-only:
the client host marks their requests with the `ryot-read-only-frame` header, so the server refuses
their operations and writes with `read-only-frame`. Their queries use `plugin-draft` RyotQL sources.
The prepared page carries the build's catalogs as `draftCatalogs`, by locale, so the frame renders
the draft's own messages in place of its plugin's installed ones.

Publication preparation reuses page graph resolution. Kernel publications use a system-only plugin
catalog. A plugin-route publication resolves the owner's plugin by package and its registered path,
and composes it as a `plugin-route` application from system plugins plus the owner's private plugins
in its dependency closure. Preparation returns that plugin set for visitor queries. It accepts a
captured composition identity and runtime entries for snapshots; live publications resolve the
active plugin revision. `publicationCatalogs` returns the catalogs of a captured composition's plugin
contributors at their composed revisions, by plugin. Runtime and private artifacts can
use scoped visitor capability grants. Publication documents use the shared artifact-access callback rather than
a separate public-only composition pipeline.

Snapshot composition materialization uses the captured graph and runtime entries through the same
composition service. It checks current installation eligibility without resolving current
exports or selecting current artifact hashes, and accepts captured private plugins only within the
dependency closure the captured published plugin declares. Capture retains image artifacts in durable storage;
visitor grants and their session revocation checks remain unchanged.
