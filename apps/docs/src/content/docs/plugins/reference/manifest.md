---
title: Manifest
description: Every section of the plugin manifest, plus the rules for relationship schemas, client declarations, browse fields, calendar sources and signal schedules.
sidebar:
  order: 2
---

The manifest is the static declaration of everything a plugin contributes: its identity, schemas,
scripts, views, providers and client surface. The server and kernel client import it directly, and
`ryot plugin build` validates it before anything else.

## Authoring the manifest

`@ryot-io/plugin-kit/manifest` exports the plugin authoring schemas and types. Wrap the
manifest in `definePlugin`, which preserves literal types while validating the strict authored
manifest, and default-export it from `manifest/plugin.ts`.

```ts title="manifest/plugin.ts"
import { definePlugin } from "@ryot-io/plugin-kit/manifest";

export default definePlugin({
  metadata: {
    packageId: PLUGIN_PACKAGE_ID,
    name: catalogMessage("plugin.name"),
    description: catalogMessage("plugin.description"),
    version: "1.0.0",
    icon: "list-checks",
  },
  crons: [],
  // ...every other required section, using [] when empty
});
```

- Required array sections use explicit empty arrays.
- Unknown fields are rejected.
- Derived sections are not authored: `ryot plugin build` derives them from the plugin's
  definitions and fails when the authored manifest declares one (see
  [Script discovery](/plugins/reference/package-layout#script-discovery)).
- `ryotRelease` is not authored either: `ryot plugin build` records the version of the
  `@ryot-io/cli` that built the archive, and servers use it to decide whether they can run it (see
  [Match the Ryot version](/plugins/authoring/building-and-distributing#match-the-ryot-version)).
- Manifest slugs use lowercase letters and numbers separated by `.`, `_` or `-`. `/` is reserved for
  path mapping.

## Sections

| Section                | Required | Purpose                                                                     | Reference                                                                      |
| ---------------------- | -------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `metadata`             | Yes      | Permanent package ID, name, description, version and icon                   | [Identity](/plugins/reference/package-layout#identity)                         |
| `dependencies`         | No       | Importer-local aliases for other plugin packages                            | [Dependencies](/plugins/reference/package-layout#dependencies)                 |
| `configSchema`         | Yes      | Plugin-owned environment configuration                                      | [Configuration schema](/plugins/reference/data-contracts#configuration-schema) |
| `userSettingsSchema`   | No       | Non-secret per-user preferences rendered by the kernel                      | [User settings](/plugins/reference/data-contracts#user-settings)               |
| `scripts`              | Derived  | Build-derived sandbox entries and requirements                              | [Script discovery](/plugins/reference/package-layout#script-discovery)         |
| `providers`            | Derived  | Provider names, information and root entity schemas                         | [Logical providers](/plugins/reference/package-layout#logical-providers)       |
| `workflows`            | Derived  | Workflow slugs                                                              | [Checkpoint workflows](/plugins/reference/execution#checkpoint-workflows)      |
| `operations`           | Derived  | Operations whose definitions declare `public`                               | [Operations](/plugins/reference/data-contracts#operations)                     |
| `hooks`                | Derived  | Before and after lifecycle hooks                                            | [Lifecycle hooks](/plugins/reference/lifecycle-hooks)                          |
| `folds`                | Derived  | Folds, one entry per subject entity schema                                  | [Folds](/plugins/reference/execution#folds)                                    |
| `userBootstrap`        | Yes      | Per-user bootstrap entities or scripts for system and private plugins       | [User bootstrap](/plugins/reference/execution#user-bootstrap)                  |
| `memberships`          | No       | Relationships the kernel keeps from member entities to a bootstrap entity   | [Memberships](/plugins/reference/execution#memberships)                        |
| `crons`                | Yes      | Scheduled system-subject dispatches                                         | [Crons](/plugins/reference/data-contracts#crons)                               |
| `importSources`        | Derived  | Payload, single-file or named-file workflow inputs                          | [Import sources](/plugins/reference/imports-and-ingestion#import-sources)      |
| `httpOrigins`          | No       | HTTP(S) origins the plugin's scripts call                                   | [Network access](#network-access)                                              |
| `httpRateLimits`       | Yes      | Deployment-global limits by normalized HTTP(S) origin                       | [HTTP rate limits](/plugins/reference/execution#http-rate-limits)              |
| `integrationProviders` | Derived  | Push, sink or yank integrations                                             | [Ingestion setup](/plugins/reference/imports-and-ingestion#ingestion-setup)    |
| `oauthProviders`       | No       | Kernel-managed OAuth clients for integration settings (system plugins only) | [OAuth providers](#oauth-providers)                                            |
| `entitySchemas`        | Yes      | Entities, events, editors, browse fields, user-data policy, merge identity  | [Data contracts](/plugins/reference/data-contracts#entity-schema-contracts)    |
| `relationshipSchemas`  | Yes      | Relationship endpoints, user-write ownership, retention and projections     | [Relationship schemas](#relationship-schemas)                                  |
| `signalSchemas`        | Yes      | Signal audience, catalog and formatter definitions                          | [Lifecycle hooks](/plugins/reference/lifecycle-hooks#hook-targets)             |
| `savedViews`           | Yes      | Plugin-owned saved views                                                    | [Saved views](#saved-views)                                                    |
| `queries`              | No       | Named RyotQL documents callers can run, plus derived computed queries       | [Declared queries](/plugins/reference/queries#declared-queries)                |
| `calendarSources`      | No       | Dated occurrences listed by the kernel calendar                             | [Calendar sources](#calendar-sources)                                          |
| `signalSchedules`      | No       | Signals emitted when dated rows fall due                                    | [Signal schedules](#signal-schedules)                                          |
| `client`               | No       | Client exports, routes, entity registrations and assistant starters         | [Client entry](#client-entry)                                                  |
| `agentInstructions`    | No       | Domain guidance for agents                                                  | [Agent instructions](#agent-instructions)                                      |

### Reference rules

- All referenced scripts, workflows, providers and config keys must exist within the declaring
  package.
- Local declaration names can repeat across packages.
- A system plugin's schema evolution is additive. A private plugin may also remove schemas and
  properties, change property types and narrow values; once its owner approves, activation deletes
  or rewrites the stored data those changes no longer fit.

## Relationship schemas

### User-write ownership

Set `userWritePolicy: "source-owner"` on structural relationship schemas when user-scoped writes must
require ownership of the source entity. The target may be global and visible.

- The rule covers creates, updates and deletes through HTTP, editors and returned changes.
- Authorized global provider writes keep their existing authority.
- Leave it omitted for personal annotations that may reference global sources.
- Enforcement uses both the pinned and the active schema, so an older execution can't bypass an
  active ownership restriction.

### Retention

The kernel deletes unused provider entities. Set `retention` on a relationship schema to describe how
its global links affect that:

| `retention`   | Meaning                                                                                                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `composition` | Links an entity to its parts, such as a course's modules and lessons. All entities joined by these links are kept or deleted together.                                                                                                              |
| `root`        | A link of this schema keeps both endpoints, such as a provider's trending marker.                                                                                                                                                                   |
| Omitted       | A reference. A kept entity keeps the directly linked entity, but not that entity's other references or parts. When an unused neighbor is deleted, the kept entity's related data is marked incomplete so the next foreground interest refetches it. |

User-scoped links, events and `entity-id` properties in user-owned data always keep an entity.

### Projections

Set `projection: { propertiesSchema }` on a relationship schema to keep derived, per-user values next
to each user-owned link, such as a library item's status.

- The output schema is strict, has at most 20 fields and shares none with the relationship
  properties.
- The [fold](/plugins/reference/execution#folds) of the link's source entity returns the values.
- RyotQL reads them through `relationship.projection` and `relationship.projectionStatus`.
- Set `keys: { filter, sort }` to list links by their projection without reading every value. `filter`
  names an `enum` output field with static choices of at most 256 characters, or a `string` field with
  `validation.maxLength` of at most 256; `sort` names a different `datetime` field. RyotQL's
  `relationshipProjection` table exposes them as `filterKey` and `sortKey` next to `value`,
  `subjectEntityId`, `relationshipSchemaSlug` and `relationshipSchemaPluginId`. Filter by plugin,
  schema and `filterKey`, then order by `sortKey` and `subjectEntityId` descending to page by index. A
  value without the field matches no filter and sorts last, and changing the keys rebuilds the
  projections.

## Client entry

`client` declares what the plugin's client contributes. Client exports are stable names, each with an
`entry` under `client/**` (`.ts` or `.tsx`) and a kind. `ryot plugin build` requires entries under
`client/entries/`:

| Kind                | Used by                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| `page`              | Routes, `notFoundPage`, entity detail pages and plugin-rendered saved views; declares a `settingsSchema` |
| `component`         | Components other plugins import                                                                          |
| `presentation`      | Grid and list entity presentations                                                                       |
| `analytics-section` | `client.analyticsSections`                                                                               |
| `home-section`      | `client.homeSections`                                                                                    |

| Field                    | Rule                                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes`                 | Map URL patterns to `page` exports                                                                                                                                                                                  |
| `entities`               | Map owned schema slugs to a detail page and grid/list presentation exports. A grid or list presentation requires a [presentation source](/plugins/reference/queries#entity-presentation-sources).                   |
| `entities.*.createRoute` | One of the declared routes. The kernel library picker offers it for creation with the search text as the `name` search parameter. Other picks, and schemas without one but with a manifest `editor`, create inline. |
| `homeView`               | A plugin-owned saved view slug, or `null`                                                                                                                                                                           |
| `notFoundPage`           | A `page` export shown for any address under the plugin that no route matches                                                                                                                                        |
| `trackers`               | Trackers built on plugin-owned saved views (see below)                                                                                                                                                              |
| `collectionPages`        | Actions on kernel collection detail (see below)                                                                                                                                                                     |
| `homeSections`           | Named sections with `name`, `icon`, `sortOrder` and a `home-section` export (see below)                                                                                                                             |
| `analyticsSections`      | Named sections with `name`, `icon`, `sortOrder` and an `analytics-section` export                                                                                                                                   |
| `assistantStarters`      | Up to three example prompts that Ryo offers when a person starts a new chat. Keep each prompt specific to the plugin's data.                                                                                        |

A `client` entry must declare at least one export.

### Device capabilities

List only the features you use in `client.capabilities`. For example, a timer might declare
`capabilities: ["scheduled-alerts", "keep-awake"]`. Omitting the list requests no access.

| Capability         | Purpose                      |
| ------------------ | ---------------------------- |
| `haptics`          | Give tactile feedback        |
| `scheduled-alerts` | Schedule local notifications |
| `keep-awake`       | Keep the screen on           |
| `live-activities`  | Show iOS Live Activities     |
| `file-sharing`     | Export a file                |

Activation review lists new requests. Approval lets the plugin ask for access on a device.
The person can decline or revoke access, and a platform can return `unsupported` even after approval.
Keep the primary task usable in either case. For example, save a timer's deadline and calculate
the time left when the screen opens again.

Request access from a dedicated plugin page. Home, Analytics, draft previews and pages sharing
code from multiple plugins cannot use these capabilities. Link to your own page from a shared section.

### Trackers

`trackers` maps plugin-owned saved view slugs to trackers: pages people record in. Named trackers
appear on the **Trackers** page, in **Log** on Home and first in the navigation editor.

| Field            | Rule                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| `name`           | `ManifestText` naming the tracker. Leave it out for a view that belongs under **More pages**         |
| `search`         | Owned entity schema slugs that search covers while the page is in navigation                         |
| `suggested`      | Adds the page to a new account's navigation and lists it first in **Log**                            |
| `action`         | An owned operation that records an entry. When it records one number, Home asks only for that number |
| `providerSearch` | Recording opens the view's **Add to library** window                                                 |
| `capturePath`    | A declared route without parameters that recording opens instead of the view                         |

Recording opens the tracker's page unless `providerSearch` or `capturePath` says otherwise. When a
plugin declares trackers, only the `suggested` ones join a new account's navigation, and its `/`
route and other views wait under **More pages**. Without trackers, the `/` route and every view
join it.

### Collection pages

`collectionPages` adds actions to the **More actions** menu on kernel collection detail. Each entry
names a `label`, `icon`, owned `entitySchemaSlugs` and a declared `route` containing a
`$collectionId` segment. The action appears only on collections that contain members of those
schemas, and opens the route with the collection's ID in that segment.

## Agent instructions

`agentInstructions` is up to 2,000 characters of domain guidance for agents, such as units,
vocabulary and which capabilities answer common requests. Keep it factual. Ryo and MCP agents
receive it with the plugin's entry when they list namespaces with `search`, and when they search
the plugin's namespace. A plugin that offers agents no operations or queries is listed for its
instructions only while it is installed, ready and visible.

## Saved views

- Saved views declare table fields and selection controls; they do not embed card projections.

Entity-browser view settings declare a `summary` for compact kernel lists such as command-center
search:

| Field      | Names                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------- |
| `image`    | A projected managed-asset field, or `null`                                                     |
| `subtitle` | A projected field with a `text`, `date`, `number`, `year` or `boolean` display kind, or `null` |

- Table columns additionally support the `rating` display kind: a nullable stored 0–100 rating shown
  in the viewer's rating scale.
- Installation rejects search, column and summary fields that the source query does not project.
- Filters and sorts come from the subject schemas' [browse fields](#browse-fields), not view
  settings. The view query's `orderBy` is the default order.

## Browse fields

An entity schema may declare `browse: { fields }`: the filters and sorts every entity browser and
collection offers for its entities. Keys are unique per schema, match `/^[a-z][A-Za-z0-9]*$/` and
avoid the reserved `collections` and `name`.

| `kind`          | Declares                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `value`         | A typed filter with a RyotQL `expression`. Add `sort` to also offer it as a sort; list types can't sort. |
| `sort`          | A sort-only `expression` with the same `sort` metadata                                                   |
| `relationship`  | The linked-entity filter shape                                                                           |
| `session-event` | The session-event filter shape                                                                           |

`value` field types are `text`, `number`, `rating`, `date`, `boolean`, `enum`, `enum-list` and
`text-list`. Enum types list unique `choices`. A `rating` expression is a stored 0–100 number:
browsers accept and summarize its bounds in the user's rating scale (a three-point choice covers its
whole bucket) and offer range operators but not equality.

### Sort metadata

```ts title="A value field that also sorts"
{
  kind: "value",
  key: "pages",
  type: "number",
  label: catalogMessage("property.pages"),
  expression: /* RyotQL expression over the "subject" alias */,
  sort: {
    label: catalogMessage("property.pages"),
    defaultDirection: "desc",
    ascending: catalogMessage("browse.sort.lowest-first"),
    descending: catalogMessage("browse.sort.highest-first"),
  },
}
```

- `label` names the sort field independently of its filter label.
- `defaultDirection` is `"asc"` or `"desc"`.
- `ascending` and `descending` are direction labels, such as "Lowest first" and "Highest first".
- Each field contributes one sort choice with a separate direction control.
- Field, choice and sort labels are manifest text (`catalogMessage("…")`, see
  [Messages](/plugins/reference/messages)); browsers receive them stamped with the plugin's
  namespace.

### Expressions

- Expressions read the browsed entity through the table alias `subject` (`BROWSE_SUBJECT_ALIAS`) and
  may use correlated subqueries.
- Their kind must match the field type (lists are JSON).
- Installation validates them with saved-view data-source access.
- Browsers rebase them onto their own query alias.

### Fields shared across schemas

- Schemas of one plugin that declare the same key form one field, so declare it with the same type,
  relationship direction or event shape on each.
- Where expressions differ, each entity reads its own schema's expression. Entities whose schema
  lacks the field never match it and sort last.
- The same key from different plugins stays separate.
- Every browser also offers the Collections filter and a Name sort.

## Calendar sources

`calendarSources` is optional; omitting it declares none.

| Field       | Required | Meaning                                                                                                               |
| ----------- | -------- | --------------------------------------------------------------------------------------------------------------------- |
| `slug`      | Yes      | Local slug                                                                                                            |
| `name`      | Yes      | Manifest text                                                                                                         |
| `icon`      | Yes      | Icon name                                                                                                             |
| `precision` | Yes      | `date` for calendar days, `instant` for timed values                                                                  |
| `subject`   | Yes      | The query alias of the occurrence's entity and its schemas, as for entity-browser views                               |
| `query`     | Yes      | One RyotQL query body: `from`, optional `where` and `joins`, and a `rows` output with `fields` and optional `include` |
| `startAt`   | Yes      | A projected date field                                                                                                |
| `instantAt` | No       | Date precision only: a projected field that supplies the occurrence time when non-null                                |
| `art`       | No       | A projected JSON field                                                                                                |
| `done`      | No       | A projected boolean field                                                                                             |
| `caption`   | No       | Row text from `catalogRowText(key, params)`                                                                           |

The kernel owns ordering, paging and the calendar window, so a query can't declare `orderBy` or
`pagination`.

### Captions

`caption` is row text: a catalog message whose every argument `params` binds to a projected field,
so queries yield codes and numbers, never English. The client renders it per occurrence. A row whose
bound value is not text or a finite number has no caption.

```ts title="manifest/calendar-sources.ts"
caption: catalogRowText("calendar-source.deadlines.caption", { kind: "kind" }),
```

```json title="shared/messages/en.json"
{
  "calendar-source.deadlines.caption": "{kind, select, task {Task due} course {Course due} other {Due}}"
}
```

### Timed rows

- When a date-precision source's `instantAt` is non-null it supplies the occurrence time; otherwise
  the row uses `startAt` as a calendar day.
- A row's `startAt` must lie within a day of its `instantAt`, because the window also bounds
  `startAt` to read fewer rows.
- The account reporting time zone determines how timed entries are grouped.

### Validation and hiding

- Installation validates the query with plugin-audience access, the field kinds, and that the
  subject alias is an entity table. `self` references bind to the installed plugin.
- Users can hide individual sources. Hidden state is per user, keyed by the exact plugin and source
  slug, and included in account backups.

## Signal schedules

`signalSchedules` is optional. A schedule emits one of the plugin's actor-audience signals when a
dated row becomes due for a subscribed user.

| Field         | Required | Meaning                                                                                                    |
| ------------- | -------- | ---------------------------------------------------------------------------------------------------------- |
| `slug`        | Yes      | Local slug                                                                                                 |
| `signal`      | Yes      | One of the plugin's signal schemas with an `actor` audience                                                |
| `subject`     | Yes      | The query alias of the due row's entity                                                                    |
| `query`       | Yes      | A RyotQL query body shaped like a [calendar source](#calendar-sources) query; `where` decides eligibility  |
| `dueAt`       | Yes      | A projected date field                                                                                     |
| `precision`   | Yes      | `date` or `instant`                                                                                        |
| `occurrence`  | Yes      | A projected text key that identifies the occurrence                                                        |
| `properties`  | Yes      | Maps signal properties to projected fields; null values are omitted                                        |
| `instantAt`   | No       | Date precision only: supplies the due instant for timed rows. A row's `dueAt` must lie within a day of it. |
| `delayDays`   | No       | Makes a row due that many days after `dueAt`                                                               |
| `freshness`   | No       | `{ maxAgeHours, confirmedAt }`: defers rows whose `confirmedAt` is older than `maxAgeHours`                |
| `entitlement` | No       | Limits delivery to accounts holding that entitlement                                                       |

### Query restrictions

- The query reads only `entity`, `relationship` and `event` tables and never the clock (`now`,
  `currentDate`). The kernel owns the due window and evaluates a schedule again only when that data
  changes or a known row falls due.
- Bound every `entity` and `relationship` table by its schema slug: compare `entitySchemaSlug` or
  `relationshipSchemaSlug` with literals in `where`, in an inner join condition, or in the table's own
  left join condition. Otherwise a change to any global row re-evaluates the schedule for every
  subscriber.

### Delivery

The kernel delivers each occurrence at most once per user on the user's reporting-time-zone day, with
two catch-up days; older rows are skipped. See the
[signal schedules module](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/signal-schedules/README.md).

## Network access

`httpOrigins` lists every HTTP(S) origin the plugin's scripts call with `host.httpCall`. Ryot refuses
a call to any other origin, so a plugin that omits the section can only call the servers people
enter (see below).

```ts title="manifest/plugin.ts"
httpOrigins: ["https://api.themoviedb.org", "https://archive.org", "https://*.us.archive.org"],
```

- An entry is a scheme, host and optional port, with no path, query, fragment or credentials.
  Entries are normalized (lowercase host, default port and trailing dot removed) and must be unique.
- `https://*` allows every HTTPS host. Use it only when a source hands the plugin addresses on
  hosts nobody can list ahead, such as podcast feeds; people approving the plugin see it as "Any
  website". Private network addresses stay blocked unless the server administrator allows them.
- A provider can declare `httpOrigins` in `defineProvider` for origins only its own runs call, such
  as `https://*` for a provider that follows feed addresses. They are reviewed with the plugin's.
- A host may start with a `*.` label, which stands for exactly one label: `https://*.us.archive.org`
  allows `https://ia800.us.archive.org` but not `https://us.archive.org` or
  `https://a.b.us.archive.org`. The rest must be a domain under a registrable name, so
  `https://*.com`, `https://*.co.uk` and `https://*.github.io` are refused.
- Every origin in `httpRateLimits`, and the origin of every OAuth provider's `tokenUrl`, must be
  allowed by an entry.
- Ryot checks every request against the list, including each redirect a server sends, before sending
  it. List the sites a listed server redirects to, such as a CDN. Every request also has to pass the
  [private network rules](/self-hosting/configuration#private-network-access).
- A refused call fails before the refused request is sent, with
  `data: { code: "origin-not-declared", origin }` and a message naming the origin. A call whose
  origin Ryot couldn't check, because a lookup failed, fails with `external-uncertain` like a
  request that may not have completed.
- People see the listed sites when they install or update a private plugin. An entry with a `*.`
  label is shown as the subdomains of the rest of its host.
- The list covers server-side code. A plugin's screens can't make network requests themselves: they
  load code, styles, fonts and files only from the plugin's own build and reach data and other sites
  through the bridge and the plugin's operations. Images and videos may still load from any address.

### Servers people enter

When a script calls a server whose address only the person knows, such as their Jellyfin, Plex or
Radarr server, give the setting that holds the address the `server-url` string format instead of
listing an origin:

```ts title="backend/integrations/providers.ts"
baseUrl: {
  type: "string",
  description: "Jellyfin server URL",
  format: { kind: "server-url" },
  validation: { required: true },
  label: catalogMessage("property.base-url"),
},
```

- `server-url` fields are top-level string fields of `configSchema`
  (`stringField({ format: { kind: "server-url" }, ... })`), integration provider settings and import
  source input schemas. They have no default value or suggestions, and their value must be an HTTP(S)
  URL.
- A script may call the origin of a server URL held by the configuration its run uses, by any of the
  run user's enabled integrations with the plugin, or by the input or settings its import or
  integration run was started with. Runs without a user, such as global crons, may call only the listed origins.
- The install and update review tells people that the plugin may contact servers they enter.

## OAuth providers

`oauthProviders` declares kernel-managed OAuth clients that integration settings can connect
through. Private plugins can't declare them (see
[Execution authority](/plugins/reference/execution#execution-authority)).

- `clientIdConfigKey` and `clientSecretConfigKey` name two different string fields of
  `configSchema`; the secret field must be marked `secret`.
- An integration settings field with the `oauth-connection` format must be a top-level string field
  naming a declared OAuth provider slug.
- The origin of `tokenUrl`, which Ryot calls to exchange and refresh tokens, must be listed in
  [`httpOrigins`](#network-access).

## Sections on Home

`client.homeSections` adds sections to the main column of Home. Each entry's key is a
stable slug local to the plugin; `name` is the heading Home shows with the `icon`, and `sortOrder`
places the section among every plugin's sections. `exportName` names a `home-section` export whose
default export accepts `HomeSectionProps` from `@ryot-io/plugin-client-sdk/plugin`. Home owns the
heading and the module's loading and failure states; the section owns its data, its empty state, and
its own retries. Home shows the sections of visible, ready plugins in one column and sizes itself to
their content.

## Fields for shared pages

Opt an entity type into [shared collections](/concepts/sharing) with `publishingFields` from
`@ryot-io/plugin-kit/manifest`. In the entity's `presentation`, spread the result alongside
your existing `owner` selection. For example, if `source` selects a year and an image locator, use the following declaration.

```ts
const presentation = {
  owner: ownerSource.fields,
  ...publishingFields(source, { detail: "year", image: "cover" }),
};
```

The keys refer to named outputs of the entity selection. Use a string or number for the detail
and an asset locator for the image. Keep private notes, account fields and unrelated values out
of the mapping. Owners decide whether to include details and images. Check the preview with
both choices off and then with each on. Visitors receive the selected values and image copies.
They can't run your plugin or access its other screens.

### Filtered lists

Choose a presentation for each document query. Use `list` for names or `gallery` when
artwork helps people browse. A gallery opens as a list when there are no images unless
the owner chooses a grid. Visitors can change the layout of one collection at a time.

```ts
publishing: {
  label: catalogMessage("publishing.owned-movies"),
  output: "movies",
  presentation: "gallery",
  images: true,
  details: true,
}
```

Select only `id` and `name` from the source entity. The two optional flags offer the owner
separate switches. Ryot looks up approved values through your plugin’s `publishingFields`
mapping for the selected entities. For example, a movie can show its poster and year while
purchase details and the original identifiers stay private.

### Single records

Use `presentation: "article"` for one event. Supply a translated `label`, the output name and
translated labels for `text` and `percent`. Project the event ID as `id`, its entity ID as
`subject`, the title as `name` and the time as `at`. The picker uses the time to distinguish
entries with the same title. Map the two optional values to nullable text and a number
from 0 to 100. The owner must select at least one available field. Visitors receive the
title and the selected values. Set `images: true` to offer the subject’s artwork.
See Media’s `share-review` query.

### Ordered lists

For a workout template, Fitness declares `presentation: "sequence"` with `output: "templates"`
and `related: "exercises"`. The first output has `id`, `name` and `references`. Each reference
contains the fields named by `reference` and `position`. The second output selects only
entity IDs and names. Ryot resolves the chosen template’s references against that output,
orders the names by position and stops preparation if a reference is missing. The original
references and the other templates stay private. Repeated exercises keep their positions.
Set `images: true` to offer illustrations for the selected exercises.

### Charts

A document query can offer an aggregate as a chart. Give it a translated `label` and select
one named output. The category must be a string group and the measure a finite number.
The Fitness workout trend uses the following projection.

```ts
publishing: {
  label: catalogMessage("client.analytics.workouts.trend"),
  presentation: "daily",
  output: "workoutTrend",
  plot: publishingPlot(["bars"], "peak"),
  category: "at",
  measure: "value",
  arguments: { metric: "workouts", grouping: "day", range: "rolling-30" },
}
```

Choose `daily` for counts grouped by calendar day. Use a calendar date or the start of the day in the owner's reporting time zone. Return one nonnegative whole number per day.
Ryot spaces the bars by date and sums the counts after the entire section has loaded.
Choose `series` for other measures or categories. Ryot keeps the order from the query.

The server supplies those fixed arguments on capture. Visitors get the category and value of
each point. Other measures, query arguments and plugin code stay on the server. Use a heading
that describes the unit and time range. A chart needs at least one point.

Import `publishingPlot` from `@ryot-io/plugin-kit/manifest` to layer `area`, `line`, `bars`
or `points` in drawing order. Use `peak` or `last` to choose the initial reading. Visitors
can focus a point to see its value. Ryot builds a script-free frame from the approved
labels and values. Visitors can open **Table** for exact values. Ryot shows the table directly
when the plugin changes or is removed, after restore, or when the data exceeds the chart’s
48 positions.
