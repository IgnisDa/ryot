# Phase 4: Pages Become Plugins

Read [00-overview.md](00-overview.md) first.

## Goal

Remove user pages as a concept (D1). Everything a page did, a private plugin with a client route
does, and it gains what pages lacked: storage, item types, operations and backend code.

## Mapping

| Page today                                          | Plugin                                                        |
| --------------------------------------------------- | ------------------------------------------------------------- |
| `client/**` and `shared/**` files                   | Same folders in the plugin source tree                        |
| `entry`                                             | A client route in the manifest                                |
| Declared `queries`                                  | Manifest `queries`                                            |
| `dependencies` and `pluginQueries`                  | Manifest `dependencies` and imported queries                  |
| Draft, compile, publish                             | Workspace draft, build, activate (phase 3)                    |
| `writeAccess` grant and `authorityRevision`          | Approved authority projection (phase 2)                       |
| Saved-view renderer `{ kind: "page", pageId }`       | Saved-view renderer `{ kind: "plugin", ... }`                 |
| Publication `{ kind: "page", pageId }`               | Publication reference to a plugin route                       |
| `pages.ndjson` in backups                           | Private plugin source and workspace in backups                |
| `page-artifact-rebuild` job                         | Phase 1's revision rebuild job                                |

## Removals

- `kernel/backend/src/modules/pages/authoring`, `pages/compiler.ts`, page write and operation
  authority, the `page` table and its foreign keys from `saved_view` and `publication`.
- The `page` RyotQL catalog, `pagesRecipe`, `pageRecipe` and the `kernel:pages.*` capabilities.
- `kind: "page"` from `@ryot-io/contract` page, saved-view and publication schemas, and
  `PageDefinition`, `PageOrigin`, `PageDraftBuildIdentity` and `PagePreviewQuerySource`.
- `kernel/client/src/modules/page-authoring` and the page routes under
  `kernel/client/src/routes/_authenticated/page-preview`.
- `backups/pages.ts` and its export and restore entries.

Page preparation, compositions and the iframe runtime stay: they already serve plugin routes.
Preview identity moves from page drafts to draft plugin revisions.

## Publications

Publications reference a plugin route of an active private or system plugin. Live mode follows the
active revision; snapshot mode freezes the revision's artifacts and captured query results as today.
Anonymous visitors still run declared queries read-only; storage and operation calls stay refused.

## Existing pages

Depends on open question 2 in the overview. If converted, a one-time migration in
`apps/server/src/migrations` turns each page into a private plugin workspace using the mapping above,
builds it and activates it with an approved projection equal to its old grant. Pages that fail to
build stay as draft workspaces that need updating.

## Touched areas

- `kernel/backend/src/modules/pages`, `modules/publications`, `modules/saved-views`,
  `modules/backups`, `modules/ryotql` catalog, `modules/agent-tools`
- `kernel/backend/src/schema/tables/pages.ts`, `publications.ts`, `views.ts`
- `packages/contract/src/modules/pages`, `saved-views`, `publications`
- `kernel/client/src/modules/page-authoring`, `modules/publications`, `modules/pages`
- `packages/kernel-messages` (remove page copy from every locale)
- `apps/docs` pages and publications documentation

## Acceptance

- No `page` table, module, catalog, recipe, contract schema or client route remains.
- A saved view can render with a private plugin's renderer export, and a publication can share a
  private plugin route, in both live and snapshot modes.
- Backups export and restore authored plugins with their source and workspace.

## Out of scope

Export and dependency typing (phase 5).
