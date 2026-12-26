---
title: Data contracts
description: Configuration and user-settings schemas, property schemas, entity schema contracts, crons, operations, change sets and review content.
sidebar:
  order: 3
---

Data contracts are the shapes a plugin promises to the kernel: what configuration it accepts, what
each property looks like, what its operations take and return, and how it writes data.

## Configuration schema

`configSchema` is strict top-level `PropertySchema` data. `definePluginConfig(packageId, fields)` from
`@ryot-io/plugin-kit/config` builds it from `stringField` and `integerField` entries; its `schema`
is the manifest's `configSchema`.

| Supported                                                  | Not supported                   |
| ---------------------------------------------------------- | ------------------------------- |
| `string`, `number`, `integer`, `boolean` and `enum` fields | Nested values, arrays and dates |
| Labels, hints, descriptions and secrets                    | Translation                     |
| Defaults and ordinary validation                           | Normalization and schema rules  |

- Compiler-derived script keys and import-source configuration requirements must name declared
  fields.
- Script configuration access is derived from `getPluginConfig` calls, not authored as a separate
  list. See [Configuration access](/plugins/reference/imports-and-ingestion#configuration-access).
- A string field with `format: { kind: "server-url" }` holds the address of a server the person runs,
  which the plugin's scripts may call. See
  [Servers people enter](/plugins/reference/manifest#servers-people-enter).
- A string field with `format: { kind: "multiline" }` holds prose, and forms give it a box of several
  lines.
- A stored configuration may be at most 64 KiB; larger saves and restores are rejected.
- Configuration is never copied into automation input or history.

### Environment variables

System configuration keys are read from environment variables named
`RYOT_PLUGIN__<PUBLISHER>__<NAME>__<CONFIG_KEY>`. Each segment is uppercased, camelCase boundaries
become `_`, and any other non-alphanumeric run (such as `-`) becomes `_`. Two keys that normalize to
the same variable are rejected.

| Package ID   | Config key        | Variable                                      |
| ------------ | ----------------- | --------------------------------------------- |
| `ryot/media` | `anilistClientId` | `RYOT_PLUGIN__RYOT__MEDIA__ANILIST_CLIENT_ID` |

Private configuration never reads environment variables.

## User settings

System and private plugins may declare `userSettingsSchema`: non-secret per-user preferences that
the kernel renders under **Settings → Plugins**.

| Supported                                                                       | Not supported                                                    |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Primitive fields, primitive arrays and static enum choices                      | Secrets, uploads, OAuth connections, objects and dynamic choices |
| `PropertySchema` labels, descriptions, ordering, defaults, validation and rules |                                                                  |

- The schema must validate an empty record after applying defaults, so initial preferences and reset
  are always valid.
- Defaults apply to absent keys, not explicit nulls. A field with a default and
  `validation.required` accepts an empty record after defaults while rejecting null choices.
- Values belong to the exact user's installation, separate from `configSchema`, and are included in
  account backups. Reset removes stored choices.
- Updates can add optional settings and widen static enum choices. Ryot rejects an update that
  removes an existing setting or narrows its accepted values. Labels and descriptions may change.

### Reading settings

- User-scoped backend scripts declare `getUserSettings` and call `host.getUserSettings()` to read
  their own plugin's current settings with defaults applied. Decode the JSON record with plugin-owned
  Effect schemas.
- Retained execution reads use the pinned manifest schema; durable activity replay retains the
  recorded read.
- System execution without a user can't read user settings.
- `getUserPreferences` returns the kernel-owned `timeZone`, the IANA zone the person's days are
  counted in, and `disableIntegrations`. Interface locale, entity content language and week start
  remain kernel preferences.
- Client code reads the same resolved settings with the client SDK's
  `usePluginUserSettings(pluginId)`.

### Writing settings

An operation changes the execution user's settings for its own plugin by returning a `settings` patch
in its [change set](#change-sets).

- The kernel selects the installation from the executing plugin and user, never from the patch.
- Each top-level key replaces the stored value.
- Keys must exist in the pinned manifest schema, and the merged document must validate against the
  active schema and stay within 64 KiB.
- Integration, import and bootstrap executions can't write settings.

:::caution[No compare-and-set]
Saves from the settings page replace the whole document, a durable run's recorded `getUserSettings`
read may be stale, and at-least-once re-execution can reapply a patch over an intervening edit of the
same key.
:::

## Property schemas

Every manifest property schema labels fields and static choices with `catalogMessage(...)` from
`shared/messages.generated.ts`. This covers configuration, user settings, entity, event,
relationship and signal properties, projections, import inputs, integration settings, search options
and page settings. Sandbox manifests write the literal `{ key }`.

| Field         | Audience                                                              |
| ------------- | --------------------------------------------------------------------- |
| `label`       | People, in forms                                                      |
| `hint`        | People: user-facing help, rendered by forms                           |
| `description` | English documentation for models and developers; never shown in forms |

- A choice of countries or other regions is `{ value: "DE", kind: "region" }` with an ISO 3166-1
  alpha-2 or UN M49 code and no label. Forms name it in the viewer's locale and list region choices,
  sorted by that name, after the other choices.
- A `string` field may list `suggestions`: raw values forms offer while still accepting any text.
  Use it instead of an `enum` when the values are not a closed set.
- Keep length and count validation for real constraints of the value, such as a protocol format.
  User-authored text and lists need none: every property document is bounded by one kernel size
  limit, and the kernel rejects larger writes.
- Kernel building blocks such as `imagesField` or `reviewPropertyFields` bring their own kernel
  messages.
- `ryot plugin build` and installation reject keys missing from the source catalog, and kernel
  messages that name no English kernel key or whose parameters do not match its arguments.
- Numeric `normalize.round.scale` in manifest property schemas other than `configSchema` applies
  half-up rounding before validation.

### RyotQL parameter labels

Every document a plugin authors, whether declared in `queries`, a saved view's `dataSources`, or a
recipe its backend or client runs inline, is a `PluginRyotQLDocument`.

- Parameter and static choice labels are `catalogMessage(...)` keys, or kernel messages from kernel
  recipe building blocks such as `reportingParameterFields`. Choice labels are optional and usually
  omitted.
- `ryot plugin build` and installation check the labels of declared documents, and stored
  definitions carry them stamped with the plugin's namespace.
- Inline documents are stamped where they enter the kernel: by the sandbox host with the run's
  plugin, and by the kernel client bridge with the requesting document's plugin.
- Shared recipe factories that accept parameter schemas constrain them with `AuthoredPropertySchema`
  (from `@ryot-io/plugin-kit/schema`).
- Tests that bind or execute a plugin document directly stamp it first with `stampRyotQLDocument`.

## Entity schema contracts

| Field                     | Contract                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mergeIdentityProperties` | Unique top-level entity properties whose persisted JSON values must match before user state can merge. Omission means no property-based merge restriction. |
| `occursAtProperties`      | Top-level date, datetime or string properties, in order, used as the entity's date (see below)                                                             |
| `artworkShape`            | `portrait`, `square`, `wide` or `logo` (whole, on a light square): the shape search results show artwork in. Omission means `portrait`                     |
| `editor`                  | Opts the schema into the kernel entity editor (see below)                                                                                                  |
| `refreshIntervalDays`     | Provider refresh interval; see [Population levels](/plugins/reference/package-layout#population-levels)                                                    |
| `browse`                  | Filters and sorts; see [Browse fields](/plugins/reference/manifest#browse-fields)                                                                          |
| `restriction`             | Withholds flagged entities from app-store readers (see below)                                                                                              |

### Entity dates

On every write the kernel stores the first `occursAtProperties` entry holding a valid timestamp as
the indexed `occursAt` column of the `entity` table, or null when none does.

- A query whose root filters `occursAt` on both sides starts from that date range, so use the column
  instead of casting the property for date windows.
- A revision can add, change or remove the declaration, and existing rows are recomputed when it
  activates.

### Restricted entities

`restriction: { property, label, retainedProperties?, hiddenEventProperties? }` names a boolean property that marks an
entity as unsuitable for app-store builds. The native apps send `x-ryot-content-restriction`, and for
those readers the kernel withholds every flagged entity's name, properties other than
`retainedProperties`, artwork and provider assets. The entity's `restriction` field then holds the
translated `label`, such as "Restricted movie", and is null otherwise.

Use `hiddenEventProperties` to omit fields from the event properties of a restricted entity.
For example, Media omits `text` and `isSpoiler` and keeps the numeric rating. When editing an
event on these clients, patch only the fields on screen so hidden values survive the edit.

- Show it with `useEntityName()` from `@ryot-io/plugin-client-sdk/react`.
- Filter `isNull(column(entity, "restriction"))` where a flagged entity should not appear at all,
  such as recommendations.
- Provider search receives `restricted: true` for these readers; exclude flagged results there.
- `null` or a missing value counts as unflagged.

### Library destinations

Set `library` on an entity schema to list it in **Add to library**. Search groups types by plugin
and uses the schema name and icon. A saved view is optional. A single-subject entity browser
opens the matching type directly.

Use `librarySchemaSlug` and `relationshipSlug` to identify existing library items. `entryActions`
lists the buttons on each result that is not in the library yet. Each has an `icon`, a translated
`label` and the `eventSchemaSlug` to record on the added item, declared on the same entity schema, or
`null` to only add it. An empty list shows one **Add** button. Register search providers for the entity schema. Each provider
can supply its own advanced options. A manual creation route belongs in `client.entities`.

`bulkActions` adds buttons to the bar people see after selecting several items in one of the
schema's saved views. Each has a `key`, an `icon`, a translated `label` and the `operationSlug` of a
public operation in the same manifest. The operation is called with `{ action, entitySchemaSlug,
entityIds }`, where `action` is the `key`, and with at most 20 entities a call, so a large selection
takes several calls. When a call fails, the person can try again: Ryot repeats that call with the same
idempotency key and goes on with the rest. Its input schema declares those three fields. Add a `warning` to an action that
destroys something: it says what is lost, and the person confirms it first. A screen with its own
`EntityBrowserController` builds the same buttons with `libraryBulkAction` from
`@ryot-io/plugin-client-sdk/browser`.

### Event history

An event schema's `history` tells the kernel how to describe its records under **Recently** on
Home and in Analytics. All fields are optional:

| Field          | Meaning                                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------- |
| `sentences`    | What a record says happened, such as "Read to page 120". Without a match, it shows the event's name |
| `together`     | Text with a `count` argument for one row that stands for every item a day's records are on          |
| `totalName`    | Plural name for a count of the items, for an entity schema that no navigation destination names     |
| `countedBy`    | `session` to count the records of one session as one. Otherwise each item counts once               |
| `component`    | `true` for records that are part of another one, such as the sets of a workout                      |
| `role`         | `completion` for finishing the item, or `session` for time spent on it                              |
| `sessionStart` | The item property that holds when a session started                                                 |
| `calendarDate` | The event property that holds the day of a record whose time is unknown                             |
| `unknownDate`  | The event property that is true when the date is unknown                                            |
| `importedBy`   | The event property that is set on imported records                                                  |
| `calculatedBy` | The event property that is set on records the plugin works out from others                          |

`sentences` are tried in order, and the first one whose properties the record has is used. Each is
row text from `catalogRowText(key, params)`, where a parameter is one of:

- `{ event: "progress" }` or `{ entity: "pages" }`: a property of the record or of its item, by its
  dotted path. `amount` converts a number first: `percent`, or `hours-of-minutes`,
  `minutes-of-minutes`, `hours-of-seconds` and `minutes-of-seconds` to split a duration.
- `{ partOf: ["show-season-to-show-episode", "show-to-show-season"] }`: the name of what the item is part of, reached by
  following these relationships to their source in turn.
- `{ text: "pages" }`: fixed text, such as a value a `select` argument chooses on.

```ts title="manifest/schemas/entity.ts"
history: {
	role: "session",
	sessionStart: "startedAt",
	sentences: [
		catalogRowText("event-schema.workout.workout-completed.sentence", {
			hours: { entity: "activeDuration", amount: "hours-of-seconds" },
			minutes: { entity: "activeDuration", amount: "minutes-of-seconds" },
		}),
	],
},
```

### Entity editor

`editor: { relationships }` opts an entity schema into the kernel entity editor. Users can then
create and edit their own entities of that schema, together with the listed relationships, through
`EntityEditorScreen` and the kernel editor save. No plugin operation is involved.

- Each entry is `{ slug, direction }`, where `direction` is `outgoing`, `incoming` or `parent`.
- Each slug must be unique and name a relationship schema declared in the same manifest that is
  anchored on this entity schema: its source for `outgoing`, its target for `incoming` and `parent`.
- `createTitle` titles the form for a new entity, such as "New book". Without it, the form is titled by
  the schema's name.
- `leadingFields` lists the fields the form shows first. `providerFields` lists optional fields only a
  provider fills in: the form leaves them out, and a save keeps their values.
- A relationship can have its own `name` in the form, and `leading: true` puts it right after the name.
- Omission means the schema has no editor.
- Adding, changing or removing an editor is an allowed evolution.

## Crons

Crons target one script or workflow script by `scriptSlug` and use either `{ cron }` or
`{ tier: "infrequent" }` as their `schedule`.

- They run with system subject through durable execution.
- When the server starts, each cron's latest slot that did not run, for example because the server
  was stopped, runs once. A slot that already ran is not repeated.
- Dispatch is skipped when `scheduler.disableDispatchers` is enabled.
- The kernel does not commit changes a cron script returns, so a cron that writes targets a workflow,
  whose steps and activities commit theirs.

## Operations

An operation definition with `public` is callable by clients and the assistant; one without is
internal and only workflows, crons and user bootstrap run it. `ryot plugin build` lists each public
operation in the archive manifest's `operations`, under the definition's `slug`, with JSON Schema
documents derived from its `input` and `output`. `operations` is never authored. Ryo and AI tools
never list operations for a demo account.

| `public` field | Required | Meaning                                                                                             |
| -------------- | -------- | --------------------------------------------------------------------------------------------------- |
| `title`        | Yes      | A short imperative phrase, such as "Log entry", that Ryo shows when a person approves the operation |
| `description`  | Yes      | Behavior, including writes, deletes, conflicts and per-item misses                                  |
| `hints`        | Yes      | `{ destructive, idempotent }`                                                                       |
| `demoAccess`   | Yes      | `allowed` or `protected`: whether a demo account may call it from a screen                          |
| `entitlement`  | No       | Entitlement required to invoke it                                                                   |

```ts title="backend/operations/exercise-note-delete.sandbox.ts"
export default defineOperation({
  name: "Delete exercise note",
  contract: exerciseNoteDeleteContract,
  public: {
    demoAccess: "protected",
    title: "Delete exercise note",
    hints: { destructive: true, idempotent: false },
    description:
      "Permanently delete an existing private exercise note and return the deleted count.",
  },
  run: (input, host) => deleteNote(input, host),
});
```

### Input and output schemas

Create each public contract with `defineOperationContract` from `@ryot-io/plugin-kit/operations`.
Declare the package ID, a literal `operationSlug`, and the `input` and `output` schemas. The build
reads the slug from the contract and generates both JSON Schema documents from its codecs. For a
backend-only operation, declare `slug`, `input` and `output` directly on the definition.

Keep the contract in the owning plugin’s `shared/` directory so its handlers and screens import
the same value. An npm consumer can import a published contract subpath. Other plugins can import only [declared client exports](/plugins/reference/package-layout#dependencies)
through a dependency alias. Publishing an npm subpath does not expose it to their screens.

- The helper rejects opaque declarations and non-JSON types, retains referenced definitions, and
  describes the encoded wire values as draft 2020-12 JSON Schema.
- The sandbox decodes every definition's input through its JSON codec, so the wire values the schema
  describes, such as `null` for an optional key, decode as they do for any JSON caller.
- It publishes representable structural constraints. Custom business checks such as timestamp
  ordering remain authoritative runtime Effect validation. Passing the published schema does not
  guarantee that the script decoder or business validation will accept the input.

### Hints

- Every operation writes or calls another service, so callers confirm each run. A read is a
  [computed query](/plugins/authoring/backend#computed-queries), not an operation.
- `destructive` marks an operation that deletes or overwrites data, independently of `demoAccess`.
- `idempotent` marks an operation whose repetition has no additional effect, including a
  destructive one.
- Descriptions should explain writes, deletes, conflicts and per-item misses so people and tool
  clients can choose operations safely.

### Results and errors

An operation's `run` returns `{ output, changes? }`. `output` is what the caller receives and what
the declared `output` schema describes. `changes` is a [change set](#change-sets) the kernel commits
after the run ends; every operation returns its writes this way. The kernel commits them atomically,
runs event policies over them, and answers `{ result, committed }`, where `committed` carries the root
entity ID and each written event ID by item identity.

| Outcome                                                        | HTTP status            |
| -------------------------------------------------------------- | ---------------------- |
| `reject(message)` from `@ryot-io/plugin-backend-sdk/operation` | 422, with the message  |
| A policy rejection of the changes                              | 422                    |
| A stale baseline                                               | 409 `changes-conflict` |
| Any other invalid or unauthorized change set                   | 502                    |

- Refuse a request that can't succeed as submitted with `reject(message)`; outputs are
  success-only.
- An operation that finds its baseline gone while reading fails with
  `StaleBaselineError({ conflict })`, which reaches the caller the same way as a stale baseline.

Pass `{ contract, input }` and any write identity to either client method.
`client.operations.invoke` resolves the output.
`client.operations.invokeCommitted` resolves `{ output, committed }` (`CommittedChanges`). Both fail a
stale baseline with `ChangesConflict` (`isChangesConflict`), carrying the commit's `conflict` code, and
a refusal with `OperationRejected` (`isOperationRejected`).

## Change sets

Scripts never write directly. They return a change set that the kernel commits atomically after the
run. `@ryot-io/plugin-backend-sdk/core` exports the `ChangeSet` type, `CHANGE_SET_LIMITS` and the
item types, plus these helpers:

| Group      | Helpers                                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| References | `rootEntity`, `existingEntity(id)`, `upsertedGlobalEntity(entitySchemaSlug, externalId)`                                     |
| Baselines  | `entityUpdateTarget(entity)`, `expectedEventFields(event, editable?)`, `expectedRelationshipProperties(properties, checked)` |
| Builders   | `createEventChange`, `updateEventChange`, `deleteEventChange`                                                                |

Every part names the writing plugin's own schemas by slug, each declared by its revision.

| Part                  | Writes                                                                                                                                                                                | Writer                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `entity`              | A root user entity create, or an update with its expected name, properties and `updatedAt`                                                                                            | User executions                                                            |
| `entities.deletes`    | User entities, cascading their events                                                                                                                                                 | User executions                                                            |
| `entities.clears`     | An entity's user data: its events and relationships                                                                                                                                   | User executions                                                            |
| `entities.merges`     | One entity's user data into another of the same plugin schema                                                                                                                         | User executions                                                            |
| `entities.ensures`    | One user entity per schema, created only when absent                                                                                                                                  | The plugin's user bootstrap script                                         |
| `relationships`       | `upserts` (`merge`/`replace`, optionally `expected`) and `deletes` between root or existing entities, or by `relationshipId`                                                          | User executions and user automation runs                                   |
| `events`              | One `changes` list of `create`, `update` and `delete` items, with `expected` session events and `baselines`                                                                           | User executions and user automation runs                                   |
| `settings`            | A patch of the plugin's settings for the execution user                                                                                                                               | User executions, except integrations, imports and bootstraps               |
| `signals`             | Signal emissions with a discriminator and optional subject entity                                                                                                                     | Automation runs; system ones need a system plugin automation               |
| `notifications`       | Messages from the plugin catalog for the run's account                                                                                                                                | User automation runs                                                       |
| `globalEntities`      | Provider-owned global entities by external ID                                                                                                                                         | System executions of a system plugin's provider                            |
| `globalRelationships` | Groups with a `self` selector (one entity schema's self relationships) or `anchored` one; existing or upserted endpoints                                                              | System executions of a system plugin                                       |
| `folds`               | Requests that the plugin's folds of entities, its own or another owner's, fold them again with no change, for the execution user (`user`) or every user who folded them (`all-users`) | User executions; `all-users` from a system execution needs a system plugin |
| `populationRequests`  | The plugin's provider-backed entities whose full provider details, related data included, the kernel fetches in the background after the commit, when it has none yet                 | User executions and user automation runs                                   |

- A `{ kind: "root" }` reference requires `entity`.
- User entities never carry provenance, global scope, ownership or `populatedAt`.
- Relationship upserts must choose `merge` or `replace`; membership upserts use `merge` to preserve
  annotations.
- Global writes run no policies.
- Notifications are queued for delivery after the commit.
- A part the writer may not write fails the whole change set.

See [Script writes](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/scripts/README.md#script-writes)
for how the kernel commits them.

### Signal notifications

A signal notification automation builds its `run` and trigger `targets` with
`signalNotification(signals)` from `@ryot-io/plugin-backend-sdk/automation`. Each signal schema
slug names a properties schema and a `notify` formatter. The targets are the emits of exactly those
signals, and `run` returns the formatted message as a change-set notification; undecodable
properties fail with `SignalNotificationError`. The trigger's `inputProjection` stays a literal
because the compiler reads it statically.

```ts title="backend/automations/notification.sandbox.ts"
const notification = signalNotification({
  "goal.reached": {
    properties: Schema.Struct({ message: Schema.String }),
    notify: ({ message }) => catalogMessage("notification.goal-reached", { message }),
  },
});

export default defineAutomation({
  slug: "notification",
  name: "Notification",
  run: notification.run,
  trigger: {
    inputProjection: { signal: { properties: ["message"] } },
    targets: notification.targets,
  },
});
```

## Review content

`@ryot-io/plugin-kit/schema` exposes shared review helpers:

| Export                  | Purpose                                                    |
| ----------------------- | ---------------------------------------------------------- |
| `ReviewContent`         | Review content fields for operation inputs                 |
| `ReviewRating`          | The rating field on its own                                |
| `requireReviewContent`  | The shared content check                                   |
| `reviewProperties`      | Maps review input to stored properties                     |
| `reviewPropertiesPatch` | Builds a properties patch from review input                |
| `reviewPropertyKeys`    | The review property keys                                   |
| `reviewRatingField`     | The rating property field                                  |
| `reviewPropertyFields`  | The review property fields, with their own kernel messages |

- Compose operation inputs from the content fields and apply the shared content check, or reuse
  `ReviewRating` with a plugin-owned text rule.
- The mapper omits absent text and rating, and stores the spoiler flag only with text and only when
  the input carries one.
- The patch sets those properties and removes every other review key.
- Ratings are stored 0–100 whatever scale the user enters them in.
- Manifest fields accept plugin-owned descriptive copy.
- Plugins keep target admission, lifecycle hooks and operation execution.
