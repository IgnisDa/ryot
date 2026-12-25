---
title: Package layout
description: How a plugin package is identified, how its source directories are organized, and how the build discovers its scripts.
sidebar:
  order: 1
---

A plugin is an npm-style package with a permanent package ID and four source roots: `manifest/`,
`backend/`, `client/` and `shared/`.

## Identity

### Package ID

Set `metadata.packageId` to a permanent `publisher/name` package ID.

| Rule            | Value                                                          |
| --------------- | -------------------------------------------------------------- |
| Segment pattern | Lowercase `[a-z0-9]+(-[a-z0-9]+)*`                             |
| Segment length  | 1–64 characters                                                |
| Reserved        | The `ryot/` publisher is reserved for bundled plugins          |
| Forks           | A fork must choose a new package ID                            |
| Publisher proof | None. Package IDs and content hashes do not verify a publisher |

The package ID is portable. The local `plugin.id` identifies one system record or one user's private
record. Names and slugs are display metadata, not selectors.

### Routes and saved-view URLs

Build URLs with the shared navigation helpers:

| Target        | Path                                              |
| ------------- | ------------------------------------------------- |
| Plugin routes | `/p/<publisher>/<name>`                           |
| Saved views   | `/v/k/<slug>` or `/v/p/<publisher>/<name>/<slug>` |

### Identity references

Domain recipes accept a `PluginIdentityReference` (from `@ryot-io/plugin-kit/schema`):

| Caller                                        | Reference to pass                                                                   |
| --------------------------------------------- | ----------------------------------------------------------------------------------- |
| Authored saved views, trusted sandbox scripts | `{ kind: "self" }`                                                                  |
| Browser contributors                          | `usePluginIdentity(packageId)`, or the non-React `client.pluginIdentity(packageId)` |
| Presentation declarations                     | `{ kind: "self" }`; the executor binds it to the selected entity's stored owner     |
| Ordinary HTTP queries                         | `local` or `{ kind: "package", packageId, scope }`, never `self`                    |

### Dependencies

Plugin dependencies are a top-level, importer-local alias map. Each alias names a package ID and the
scope it is installed in:

```ts title="manifest/plugin.ts"
dependencies: {
  media: { packageId: PluginPackageId.make("ryot/media"), scope: "system" },
},
```

- Every `package` reference in [declared queries](/plugins/reference/queries#declared-queries),
  saved views, [browse fields](/plugins/reference/manifest#browse-fields),
  [calendar sources](/plugins/reference/manifest#calendar-sources),
  [signal schedules](/plugins/reference/manifest#signal-schedules) and
  [hook targets](/plugins/reference/lifecycle-hooks#target-owners) must name a declared dependency.
- Client imports use `@ryot-io/plugins/<alias>/<export-name>`; backend and shared code can't import
  other plugins. Compilation replaces the alias with the exact scoped package target; it does not
  install dependencies or select revisions.
- Imports type-check against the dependency's source: on a server, the active version of the system
  plugin, or of the account's own private plugin, with that package ID. Another account's private
  plugins are never available, and the build fails with `dependency-unavailable`. An import of an
  export the dependency doesn't declare fails with `RYOT_CLIENT_PLUGIN_EXPORT` at the import, naming
  the export and listing the dependency's exports.
- A plugin can declare at most 8 dependencies. The build reads up to 2 MiB of each dependency's
  client and shared TypeScript and messages, and 4 MiB across all of them; a dependency over either
  limit fails the build with `dependency-too-large`, and one whose messages don't compile fails it
  with `dependency-catalog-invalid`.
- Installation and activation require each dependency to be available with every export the plugin
  imports, and refuse dependencies that lead back to the plugin. Shipped plugins can't depend on each
  other in a cycle either. Page composition includes dependencies that ship a client. Adding a dependency or
  importing another of its exports needs approval, like any growth in what a plugin can do.
- `ryot plugin build` loads each dependency, and the source its imports type-check against, from an
  installed npm package whose `manifest/plugin.ts` is its manifest (see
  [CLI](/plugins/reference/cli#dependency-resolution)).
  Ryot's own plugins are published as `@ryot-io/media-plugin` (`ryot/media`) and
  `@ryot-io/fitness-plugin` (`ryot/fitness`); install them at the same version as your other
  `@ryot-io/*` packages.
- Dependencies grant no write authority. Your backend code can't write a dependency's item types or
  point changes at its items; screens change its data by invoking its operations with
  `client.operations.invoke` and its shared operation contract. Contributors share one JavaScript realm, so identity
  bindings do not isolate modules.
- An update of the dependency never changes your plugin's data. While your plugin depends on it, an
  update that removes a client export your plugin imports or an operation is refused. Removing a
  declared query can make
  your plugin show errors or nothing until you update it, so declare your own manifest queries over
  the dependency's item types. A hook on a type the update removes stops running, and your plugin is
  marked as needing an update. Your plugin keeps its build and loads the dependency's current
  version.

### Scope conflicts and backups

- A system package ID can't be installed privately.
- When system activation meets a retained private claim, the private installation is quarantined
  with its data intact until it is explicitly re-enabled.
- Backups remap typed plugin references by package ID and scope. IDs inside opaque plugin JSON are
  not rewritten.

System configuration for a package is read from environment variables derived from the package ID;
see [Configuration schema](/plugins/reference/data-contracts#environment-variables).

## Source roots

| Root        | Build output                               | Owner and allowed dependencies                                                         |
| ----------- | ------------------------------------------ | -------------------------------------------------------------------------------------- |
| `manifest/` | The manifest                               | Manifest and declarations; `manifest/plugin.ts` is the manifest entry                  |
| `backend/`  | Compiled JavaScript                        | Sandbox entrypoints and libraries; may import siblings and `shared/`                   |
| `client/`   | Emitted client assets                      | Optional client source; uses plugin kit, client SDK and UI SDK, siblings and `shared/` |
| `shared/`   | Bundled when reachable into scripts/assets | Environment-neutral `.ts`; may import shared siblings and plugin-kit entry points      |

`shared/messages/<locale>.json` holds the plugin's message catalogs; see
[Messages](/plugins/reference/messages).

### Import boundaries

- Backend, client and shared sources never import `manifest/`.
- Manifest sources import only other manifest sources, `shared/` and the plugin-kit entry points
  shared sources may use, plus `@ryot-io/plugin-kit/manifest` and `@ryot-io/plugin-kit/config`. They
  never import `backend/`.
- Environment-neutral values used by both the manifest and backend belong in `shared/`.
- Nothing manifest-only belongs under `backend/`, `client/` or `shared/`.

### Client sources

- Client entries default-export components or presentation definitions. They do not mount or
  bootstrap an application. The compiler generates one application bootstrap and React root for
  plugin routes, entity pages, saved-view renderers and plugin home pages.
- Public cross-plugin imports use `@ryot-io/plugins/<dependency-alias>/<export-name>` and must name a
  declared client dependency.
- Client code may read `usePageContext().target.kind`, but must derive target paths, route
  parameters, entity IDs and entity schema slugs from the live routing APIs. The kernel retains and
  reuses a client realm across locations, so the initial page context is not a navigation state
  source.
- Navigation owns scroll and focus. A new screen opens at the top with focus on its screen
  container, going back restores the screen returned to, and page-search replacements keep both.
  Push a route for new content and replace page search for state of the same screen. Do not reset
  scroll or move focus on navigation. Routes whose pages render the same component are one screen, so
  replacing one with another updates it in place.
- Client code runs in an opaque-origin iframe without `localStorage`. Keep per-device preferences
  with the client SDK's `useDeviceStorage`.
- Plugins can request a kernel-rendered fixed card through `client.iosLiveActivities`; the client SDK
  documents its Effect API and lifecycle.

Manifest-level client declarations (exports, routes, entity registrations, assistant starters) are
covered in [Client entry](/plugins/reference/manifest#client-entry).

### Backend areas

Backend entrypoints are grouped under `automations/`, `bootstrap/`, `imports/`, `integrations/`,
`operations/`, `queries/`, `workflows/` and `providers/`. Cross-area code belongs in `backend/lib/`.

## Providers

Each provider is one sandbox entry that default-exports `defineProvider` from
`@ryot-io/plugin-backend-sdk/provider`. By convention it lives at
`backend/providers/<entity schema>/<source>/provider.sandbox.ts`, with the operations' code in
sibling modules.

```ts title="backend/providers/anime/anilist/provider.sandbox.ts"
import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { details, search, translate } from "./shared";

export default defineProvider({
  slug: "anime.anilist",
  entitySchema: "anime",
  translationInputs: { anime: [] },
  name: catalogMessage("provider.anilist.name"),
  information: { source: "anilist", canonicalLanguage: "en" },
  operations: { details, search, translate },
});
```

`entitySchema`, `name` and `information` become the provider's manifest entry. `operations` maps
each supported operation to its `run`, which takes the input and returns the output of that
operation's standard contract. Type a `run` written in another module with
`defineProviderOperation("details", run)`.

| Operation        | Purpose                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------- |
| `details`        | Required. Populates one entity and its children, and related groups at `full` level           |
| `search`         | Searches the source; may declare a `searchOptionsSchema`                                      |
| `search-options` | Supplies dynamic choices for the search schema; required when that schema has dynamic choices |
| `related`        | Pages through related-entity groups; may declare `relatedInputs`                              |
| `assets`         | Supplies the full artwork inventory; declares `assetInputs`                                   |
| `resolve`        | Maps `{ value, identifierType }` to the source's `externalId`, or `null`                      |
| `translate`      | Translates an entity's canonical properties; declares `translationInputs`                     |

A provider declares `assetInputs` exactly when it has `assets` and `translationInputs` exactly when
it has `translate`; only a provider with `related` may declare `relatedInputs`, and only one with
`search` may declare `searchOptionsSchema`.

An operation in a provider's directory, such as
`backend/providers/movie/tmdb/trending.sandbox.ts`, runs as the provider its path spells
(`movie.tmdb`). It shares that provider's cache namespace and, in a system plugin, may upsert global
entities.

A result has a `title` and `externalId`, and can have an `imageUrl`, a plain-text `description` shown
when a person looks closer, and `metadata` that tells it from its namesakes, such as an author, a year,
`{ minutes }` or one of the plugin's messages.

Search results return `details.nextPage` independently of an optional `details.totalItems`. Omit the
total when the source does not provide it; a continuation does not prove an exact catalog count.

### Population levels

`details` receives `{ externalId, level? }`. `level` is `"base"` or `"full"`; absent means `full`.

- The provider result is authoritative. The kernel does not pass existing properties to `details` or
  preserve omitted old property keys when provider data is updated.
- At `base`, return entity fields and child entities and skip fetching related data. The kernel
  ignores any `relatedEntityGroups` returned at `base`.
- At `full`, return related groups as well.

An entity schema may declare `refreshIntervalDays`, a positive integer. When a page shows an entity
of that schema whose data is older than the interval, the kernel refreshes it from the provider,
trying at most once per day. Without it, data refreshes only on request or through monitoring.
Server administration can override the interval per schema.

### Provider assets

A provider can include `assets` on a details result or any child result. Each remote asset has a
stable source ID, a purpose and a URL, with optional language and rendition URLs. For a provider
without an `assets` operation, omission leaves prior assets alone and an empty list clears them.

A provider with an `assets` operation declares `assetInputs`, mapping supported root or child schema slugs to the
canonical properties needed to address them.

| Input              | Meaning                                       |
| ------------------ | --------------------------------------------- |
| `externalId`       | The entity's external ID                      |
| `entitySchemaSlug` | The schema being addressed                    |
| `properties`       | Only the properties selected by `assetInputs` |
| `continuation`     | `null` for the first page                     |

It returns `{ assets, coverage }` using the same coverage contract as
[paged related groups](#paged-related-groups).

- Details assets provide initial artwork and preferred source IDs. Imports and refreshes save only these.
- The kernel calls `assets` when a page declares `assets` interest in the entity, such as while a
  gallery is open, or when enrichment is requested for `assets`.
- `assetStatus` on the entity says whether the provider lists a full inventory and how far fetching
  it has come. After newer details it reads `partial`, and the next interested page fetches again.
- The full inventory replaces the published set after complete coverage.
- A source-limited, failed, interrupted or superseded refresh leaves the prior set visible.

### Paged related groups

Every `details` related-entity group and every `related` result declares `coverage`:

| Coverage                               | Meaning                                                           |
| -------------------------------------- | ----------------------------------------------------------------- |
| `{ status: "complete" }`               | The declared inventory is exhausted, including an empty inventory |
| `{ status: "more", continuation }`     | Carries the next page's JSON cursor, at most 4 KiB encoded        |
| `{ status: "source-limited", reason }` | The source can't supply the declared inventory                    |

A group with more pages requires a `related` operation. It receives
`{ externalId, entitySchemaSlug, properties, relationshipSchemaSlug, direction, continuation }` and
returns `{ entities, coverage }`; `properties` is empty for root pages.

- Each call is its own sandbox execution with its own host-call budget.
- The kernel writes each page as it arrives, so a page must be self-contained.
- Only complete coverage permits an `authoritative` sweep.
- A source-limited page saves its entries and ends the group. Existing links absent from the
  result stay in place. The request can succeed with partial or missing related data.
- Repeated cursors and exhausted execution or page budgets also fail.
- Curated selections must have a defined scope: completing a recommendation selection does not imply
  that a source's entire catalog was fetched. Do not disguise an arbitrary inventory cap as a
  selection.
- A full population waits for all related pages and authoritative sweeps before marking related data
  complete. Root data is published earlier, and pages remain visible while partial.

See [provider population](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/entities/providers/README.md#paged-related-groups)
for the kernel side.

### Child related groups

A provider with a `related` operation may also declare `relatedInputs`, which gives child entity schemas their own
related level.

- Each entry names the child's addressing properties and its groups (`relationshipSchemaSlug`,
  `direction`, `synchronization`).
- Each group's relationship must anchor on the child schema, and the provider root can't be
  declared.
- A child's related level populates on foreground interest or refresh. Its first page receives a
  `null` continuation and the selected properties.
- The parent's population still owns the child's canonical data.

See [child related groups](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/entities/providers/README.md#child-related-groups).

### Translations

A provider with a `translate` operation declares `translationInputs`, a map from supported
entity-schema slugs to the canonical property keys the operation needs. The kernel pins this
declaration with the provider script revision.

- The required input is `{ name, externalId, entitySchemaSlug, language, properties }`. `name` is the
  captured canonical name, and `properties` contains only the selected canonical properties.
- The full input, including the name, is bounded.
- Missing selected data or an oversized translation input fails closed. The kernel never falls back
  to the full properties object.
- A successful empty translation result is a negative-cache result, distinct from workflow failure.

## Script discovery

`ryot plugin build` compiles every local `backend/**/*.sandbox.ts` entry and derives the archive
manifest's `scripts` section from them; `scripts` is never authored. It also derives these manifest
entries from the definitions. The authored manifest declares none of them, except that authored
document queries sit beside derived `queries` entries; the build fails on a name both use.

| Entry                  | Derived from                                                             |
| ---------------------- | ------------------------------------------------------------------------ |
| `operations`           | Each `defineOperation` with `public`                                     |
| `providers`            | Each `defineProvider`                                                    |
| `queries`              | Each `defineQuery`                                                       |
| `hooks`                | Each `defineAutomation` and `defineAutomationPolicy`, from its `trigger` |
| `workflows`            | Each `defineWorkflow`                                                    |
| `importSources`        | A workflow's `importSources`                                             |
| `integrationProviders` | A workflow's `integrationProviders`, and an automation's push providers  |
| `folds`                | Each `defineFold`, one entry per subject entity schema                   |

A derived entry's slug is its definition's slug, and its `scriptSlug` names that definition.

- Archives contain the authored sources; `ryot plugin build --cache` adds the compiled build.
- The server builds a private plugin from its archive's sources when it is installed or updated.
  Only system plugins shipped with the server install from the cache, validated by structure and
  hashes without recompilation.
- Renaming a script slug requires updating its authored references, such as crons and user
  bootstrap.

See the [archive format](https://github.com/IgnisDa/ryot/blob/main/packages/plugin-archive/README.md).

### Script entries

Each entry default-exports exactly one direct definition call. Its `name` and `slug` use literals or
module-level constants. For public operations the compiler reads the slug and input and output
schemas from the shared `contract`. An operation's `run` returns an Effect.

```ts title="backend/operations/exercise-note-delete.sandbox.ts"
import { deleteEventChange } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EventId } from "@ryot-io/plugin-kit/schema";

import { ExerciseNoteDeleteInput, ExerciseNoteOutput } from "../../shared/exercise-note-operations";
import { requireExerciseNote } from "./exercise-notes";

export default defineOperation({
  name: "Delete exercise note",
  slug: "exercise-note-delete",
  output: ExerciseNoteOutput,
  input: ExerciseNoteDeleteInput,
  run: (input, host) =>
    Effect.gen(function* () {
      const eventId = yield* requireExerciseNote(input.noteId, host.executeRyotql);
      return {
        output: { count: 1 },
        changes: { events: { changes: [deleteEventChange(EventId.make(eventId))] } },
      };
    }),
});
```

A definition authors only its identity and kind-specific fields: an operation's `public`, an
automation's `trigger`, a workflow's import sources and integration providers, a fold's `subjects`,
`events` and `rollups`, and a provider's operations with its `searchOptionsSchema`,
`relatedInputs`, `assetInputs` or `translationInputs`. No definition contains capabilities,
configuration requirements, OAuth fields or executable dependencies. The compiler derives those
from the entry's used code and writes them to the build-derived script metadata. There are no driver
maps or runtime kind selection.

Script slugs (and other sandbox slugs) use lowercase letters and numbers separated by `.`, `_` or
`-`; `/` is reserved for path mapping.

### Script kinds

| Kind               | Helper                   | Use                                                                                                |
| ------------------ | ------------------------ | -------------------------------------------------------------------------------------------------- |
| `operation`        | `defineOperation`        | Public `plugins.invoke` entrypoint with `public`; otherwise a workflow activity, cron or bootstrap |
| `workflow`         | `defineWorkflow`         | Bounded orchestration with explicit saved checkpoints; no local host capabilities                  |
| `automation`       | `defineAutomation`       | After hook (`automationType: "automation"`)                                                        |
| `automation`       | `defineAutomationPolicy` | Before hook (`automationType: "policy"`)                                                           |
| `provider`         | `defineProvider`         | One provider and the operations it supports                                                        |
| `fold`             | `defineFold`             | Values derived from its subjects' events                                                           |
| `page-recognition` | `definePageRecognition`  | What a web page shows, for a browser integration                                                   |

Activities and workflows are covered in
[Checkpoint workflows](/plugins/reference/execution#checkpoint-workflows); hook scripts in
[Lifecycle hooks](/plugins/reference/lifecycle-hooks); folds in
[Folds](/plugins/reference/execution#folds).

### Logical providers

- A provider requires `details` and may support `search`, `search-options`, `related`, `assets`,
  `resolve` and `translate`, all in its one script. The script's slug is the provider slug, and its
  build-derived `providerOperations` lists the operations it supports.
- The kernel calls the script with `{ operation, input }`, and the runner applies that operation's
  standard contract.
- Dynamic choices in a search schema require that provider's `search-options` operation.
- Archive `providers` contain only descriptive metadata, including `rootEntitySchemaSlug`, which
  references an entity schema from the same plugin.
- User-effective provider and schema resolution includes ready private installations only for their
  owner. APIs without user context resolve system definitions only.
- Persisted provenance uses the stable plugin ID, not the installation ID.

### Failures and Effect imports

- Sandbox definition helpers infer the `run` failure type from its implementation. Use typed or
  tagged failures for expected plugin errors; host capability calls contribute `SandboxHostError` to
  that type.
- Workflow body failures become failed replay envelopes.
- Import Effect modules from `@ryot-io/plugin-kit/effect`. Workflows take the deterministic
  `Effect` from `@ryot-io/plugin-backend-sdk/workflow` instead: workflow code can't import
  `Effect`, `Clock`, `Semaphore` or `SecureRandom` from `@ryot-io/plugin-kit/effect`, nor the module
  as a namespace or wildcard re-export, and can't read the clock through `DateTime.now`.

## Import paths

Each plugin-facing symbol has exactly one import path:

- `@ryot-io/plugin-kit/*` holds environment-neutral code: Effect, RyotQL builders and recipes,
  schemas and brands, messages, the manifest helpers and the configuration builders
  (`@ryot-io/plugin-kit/config`).
- `@ryot-io/plugin-backend-sdk/*` holds backend-only code, `@ryot-io/plugin-client-sdk/*`
  client-only code, and `@ryot-io/plugin-ui-sdk/*` components.
- Plugin sources never import `@ryot-io/contract`, `@ryot-io/ryotql`, `@ryot-io/ryotql-recipes`
  or `effect`; the repository's lint configuration refuses them in `manifest/`, `backend/`,
  `client/` and `shared/`.

## Shared sources

`shared/**` accepts `.ts`, not `.tsx`. Relative imports stay inside `shared/`, and the only bare
imports allowed are these plugin-kit entry points:

| Module                            | Exports                                                                                                                     |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `@ryot-io/plugin-kit/compression` | `deflateSync`, `inflateSync`                                                                                                |
| `@ryot-io/plugin-kit/effect`      | `Effect`, `Schema`, `Option`, `Result`, `DateTime`, `Array` and the other Effect modules                                    |
| `@ryot-io/plugin-kit/ryotql`      | Query builders and recipe helpers, not application recipes; see [Recipe helpers](/plugins/reference/queries#recipe-helpers) |
| `@ryot-io/plugin-kit/languages`   | Language catalog helpers; see [Languages](/plugins/reference/messages#languages)                                            |
| `@ryot-io/plugin-kit/messages`    | `Message`, `LocalMessage`, `DisplayText`, `isMessage`, `isCalendarDate` and builder types                                   |
| `@ryot-io/plugin-kit/schema`      | Shared schemas and brands, `JsonValue`, `strictStruct`, `roundHalfUp`, review and reporting helpers                         |

- The plugin client and backend compilers enforce the same rule, and reject client-only or
  backend-only SDK imports.

:::caution[Unreachable files are not checked]
Only sources reachable from a declared client or sandbox entry are checked. A plugin with no client
entry can therefore leave otherwise unreachable shared files unchecked.
:::
