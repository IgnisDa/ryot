# Phase 4: Pages Become Plugins

Read [00-overview.md](00-overview.md) first.

## Goal

Remove user pages as a concept (D1). Everything a page did, a private plugin with a client route
does, and it gains what pages lacked: storage, item types, operations and backend code.

## Mapping

| Page today                                     | Plugin                                                       |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `client/**` and `shared/**` files              | Same folders in the plugin source tree                       |
| `entry`                                        | A client route in the manifest                               |
| Declared `queries`                             | Manifest `queries`                                           |
| `dependencies` and `pluginQueries`             | Manifest `dependencies` and imported queries                 |
| Draft, compile, publish                        | Workspace draft, build, activate (phase 3)                   |
| `writeAccess` grant and `authorityRevision`    | Approved authority projection (phase 2)                      |
| Saved-view renderer `{ kind: "page", pageId }` | Saved-view renderer `{ kind: "plugin", ... }`                |
| Publication `{ kind: "page", pageId }`         | Publication reference to a plugin route                      |
| `pages.ndjson` in backups                      | `plugin-workspaces.ndjson`, including never-activated drafts |
| `page-artifact-rebuild` job                    | Phase 1's `PluginRevisionRebuildJob`; nothing new            |
| Page frame write authority header              | `ryot-read-only-frame` presence header                       |
| `client.page.query` and `client.page.describe` | `client.publication.query` and `client.publication.describe` |

## Removals

- `kernel/backend/src/modules/pages/authoring`, page write and operation authority, the `page`
  table and its foreign keys from `saved_view` and `publication`.
- Page compilation: `ClientPluginCompiler.compilePage` and the client compiler's `kind: "page"`
  input, page client artifacts and `client_artifact.page_declaration_hash`. There is no
  `pages/compiler.ts`; compiler warm-up uses a `kind: "kernel"` input.
- The `page` RyotQL catalog, `pagesRecipe`, `pageRecipe` and the `kernel:pages.*` capabilities.
- `kind: "page"` from `@ryot-io/contract` saved-view and publication schemas, and the user-page
  schemas in the contract `pages` module: `PageDefinition`, `PageOrigin`, `PageDraftBuildIdentity`
  and `PagePreviewQuerySource`. The `pages` module itself stays for client-page preparation, and the
  manifest export `kind: "page"` stays.
- `kernel/client/src/modules/page-authoring` and the page routes under
  `kernel/client/src/routes/_authenticated/page-preview`.
- `backups/pages.ts` and its export and restore entries.

Page preparation, compositions and the iframe runtime stay: they already serve plugin routes.
Preview identity already moved to draft plugin revisions in phase 3. Draft previews are read-only
frames: the client sends the `ryot-read-only-frame` header and the server refuses their writes with
`read-only-frame`.

## Publications

Publications reference a plugin route of one of the owner's ready private or system plugins. Live
mode follows the active revision; snapshot mode freezes the revision's artifacts and captured query
results as today. The visitor composition admits the owner's private plugins only through the
published plugin's dependency closure. Anonymous visitors run only the published plugin's manifest
queries, read-only: the host maps the plugin's own `client.data.queryDeclared` calls to visitor
queries, and refuses inline and dependency queries, storage and operation calls. The publications
manager shares plugins' root routes.

## Existing pages

Existing pages are dropped (D11). There is no fallback or revoke behaviour: the single baseline
migration is regenerated without the page schema, and backups from earlier releases are refused as
an unsupported version.

## Touched areas

- `kernel/backend/src/modules/pages`, `modules/publications`, `modules/saved-views`,
  `modules/backups`, `modules/ryotql` catalog, `modules/agent-tools`, `modules/accounts/auth`,
  `modules/scripts/authorization`, `modules/plugins/operations`
- `kernel/backend/src/schema/tables/pages.ts`, `publications.ts`, `views.ts`
- `packages/contract/src/modules/pages`, `saved-views`, `publications`
- `kernel/client/src/modules/page-authoring`, `modules/publications`, `modules/pages`
- `packages/plugin-client-contract`, `plugin-client-sdk`, `plugin-client-compiler` and
  `kernel-renderers`
- `packages/kernel-messages` (remove page copy from every locale)
- `apps/server/tooling`
- `apps/docs` pages and publications documentation

## Acceptance

- No `page` table, module, catalog, recipe, contract schema or client route remains.
- A saved view can render with a private plugin's renderer export, and a publication can share a
  private plugin route, in both live and snapshot modes.
- Backups export and restore authored plugins with their source and workspace, including
  never-activated drafts; restored drafts rebuild through a `plugin-workspace-build` job after the
  restore commits.

## Out of scope

Export and dependency typing (phase 5).
