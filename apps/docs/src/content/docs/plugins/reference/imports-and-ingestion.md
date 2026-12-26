---
title: Imports and ingestion
description: Retry-safe submissions, import sources and their inputs, configuration and integration access from scripts, ingestion setup readiness and run reports.
sidebar:
  order: 7
---

Imports and integrations bring outside data into Ryot through plugin workflows.

## Submissions

Retry-safe operation inputs spread `SubmissionEnvelope.fields` from `@ryot-io/plugin-kit/schema`.

| Field           | Rule                            |
| --------------- | ------------------------------- |
| Submission time | An `IsoTimestamp`               |
| Submission ID   | Nonblank, at most 96 characters |

```ts title="shared/log-operations.ts"
import { NonBlankString, SubmissionEnvelope } from "@ryot-io/plugin-kit/schema";

export const LogEntryInput = Schema.Struct({ ...SubmissionEnvelope.fields, note: NonBlankString });
```

`NonBlankString` rejects whitespace-only text.

### Follow-ups

When a page saves something with `useBackgroundSubmission`, Ryot shows a message once it's saved. Return `followUps` in
the operation's output to offer what a person can still do about it from that message.

| Field           | Meaning                                                                                 |
| --------------- | --------------------------------------------------------------------------------------- |
| `operationSlug` | The operation Ryot runs for whatever the person picks                                   |
| `context`       | JSON your follow-up operation needs                                                     |
| `undo`          | Optional. `true` offers **Undo**                                                        |
| `date`          | Optional. `true` offers **Change date**                                                 |
| `rate`          | Optional. `true` offers a star rating in the person's scale                             |
| `more`          | Optional. One more action: its `label`, and `done`, the message shown once it's applied |

The follow-up operation takes `FollowUpInput`: the submission fields, `context`, `eventIds` (every
event created from this message so far, not the ones it changed) and `action`.

| `action.kind` | Carries                                |
| ------------- | -------------------------------------- |
| `undo`        | Nothing                                |
| `more`        | Nothing                                |
| `date`        | `calendarDate`, such as `2026-09-25`   |
| `rate`        | `rating`, from 0 to 100 in every scale |

```ts title="shared/log-operations.ts"
import { FollowUpInput, OperationFollowUps } from "@ryot-io/plugin-kit/schema";

export const LogEntryOutput = Schema.Struct({ followUps: Schema.optionalKey(OperationFollowUps) });

export const LogFollowUpInput = Schema.Struct({
  ...FollowUpInput.fields,
  context: Schema.Struct({ entityId: Schema.String }),
});
```

`context` comes back as you returned it. When an action changes what the next one needs, such as a new
date that **Undo** has to take back too, return the new context from the follow-up operation as
`followUpContext`. `OperationFollowUpResult` holds that field.

Check that the events in `eventIds` still exist and belong to your plugin before you change them.

## Import sources

Import sources map strict input schemas to workflows. A workflow lists the sources that start it in
its definition's `importSources`, and `ryot plugin build` derives the manifest's `importSources`
from them. Each declares a `slug`, `name`, `description`, an `inputSchema`, and optionally
`exportHelp` and a `plan`.

| Input kind   | How it is declared                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Upload       | Top-level string fields with the upload format. The kernel validates each file and exposes it by field name for `readNamedArtifact(key)`. |
| Payload only | Ordinary fields                                                                                                                           |

- Input schemas are strict, use static choices only, and allow uploads only as top-level string
  fields.
- `exportHelp` declares a `docsUrl`, `steps`, or both. Steps are manifest text.

### Input schema helpers

Build input schemas with `@ryot-io/plugin-kit/import-inputs`:

| Helper                      | Declares                                                                                 |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| `uploadInputSchema`         | The upload field, with plugin-owned label, hint, description and allowed file extensions |
| `timezoneUploadInputSchema` | The upload field plus a required timezone field with plugin-owned label and hint         |

Export documentation links stay plugin-owned.

```ts title="backend/imports/import.sandbox.ts"
import { timezoneUploadInputSchema } from "@ryot-io/plugin-kit/import-inputs";

importSources: [
  {
    slug: "hevy",
    exportHelp: { docsUrl: "https://docs.ryot.io/importing/hevy" },
    name: catalogMessage("import-source.hevy.name"),
    description: catalogMessage("import-source.hevy.description"),
    inputSchema: timezoneUploadInputSchema(
      {
        allowedFileExtensions: ["csv"],
        description: "Hevy workout export CSV",
        label: catalogMessage("property.hevy-export"),
        hint: catalogMessage("property.hevy-export-hint"),
      },
      { label: catalogMessage("property.timezone"), hint: catalogMessage("property.timezone-hint") },
    ),
  },
],
```

### Plans

An import source (or a yank, sink or browser integration provider) can declare a
`plan`. `plan.selections` picks between alternative scripts:

- Each selection has a fixed `value`, or a top-level settings `field` and finite `cases` mapping
  setting values to alternative keys.
- Selections are validated against compiled dependencies.
- Plan selection is pure and returns an ingestion operation and selection map. It performs no source
  requests or writes.

Alternatives are declared with `defineExecutableAlternatives`; see
[Executable references](/plugins/reference/execution#executable-references).

`plan.providers` names the provider scripts that every record of the source comes from, such as
`["movie.tmdb", "show.tmdb"]`. A person can then start the source only once those providers are
configured. Leave out providers that only some records or settings use.

### Import writes

A chunk's items name their entities by `alias`, local to the item. An entity or relationship intent
may also declare a `runKey`. Every entity reference (`entityAlias`, `sessionEntityAlias`,
`sourceAlias`, `targetAlias`, `subjectEntityAlias`) accepts `{ runKey }` instead of an alias, which
names the entity an earlier item of the same run committed under that key, in this chunk or an
earlier one. A property's entity or relationship reference field may hold `{ runKey }` too; it is
replaced by the ID of the entity or relationship that key names before the item commits.

```ts title="An event-only item"
{
  recordId: "reading-2",
  entities: [],
  relationships: [],
  subjectEntityAlias: { runKey: "metric:weight" },
  events: [{ operationId: "reading-2", entityAlias: { runKey: "metric:weight" }, ... }],
}
```

- A run key that no earlier item committed fails the intents that name it with
  `input-transformation-failed`; the rest of the item still commits, unless its events form an event
  group, which then fails whole.
- An event group needs a subject alias within the item; a `{ runKey }` subject only identifies the
  record.
- An item declaring a run key another item of the run already committed, or an entity whose
  properties name a key no earlier item committed, fails with `input-transformation-failed`.
- An `existingOnly` entity intent with a `providerResolution` fails its item with
  `provider-resolution-failed` when the provider finds no entity.
- An item its policies refuse records its intents `unsuccessful` with the policy's reason.
- An item may name `owner`, the owner of the definitions it writes; a plugin's items may only name
  the plugin itself. A failure may name the `recordId` its issue is attributed to.
- Consecutive items that only create events, none coalesced, about entities earlier items committed
  commit together as one change set. Each event keeps its own outcome and issues, as it would in its
  own item, except that a failure of the whole change set, such as a policy execution error, fails
  every event in it.
- Import writes use immutable captures, stable batch identities and kernel receipts.
- Save the next cursor only after applying the batch and its required confirmation.
- Cancellation preserves committed records; ambiguous external deliveries keep their existing retry
  policy.

See [Checkpoint workflows](/plugins/reference/execution#checkpoint-workflows) for how steps commit.

## Configuration access

`getPluginConfig({ required: ["token"], optional: ["threshold"] })` reads only the requested keys
from the pinned configuration revision.

- The compiler derives required and optional keys from the used calls, including calls reached
  through local helpers. Keys must be literals or finite typed values.
- Values keep their exact `JsonValue` shape, so declared defaults such as `false` and `0` are
  returned rather than treated as missing.
- Missing required values fail with `missing-required-config` in SDK error `data`. Unavailable
  optional values are omitted.
- Unrequested keys are not available to the script.
- The compiler records key metadata, not generated files for the full configuration schema. Scripts
  do not author per-script key lists.
- Configuration is never copied into automation input or history. A stored configuration may be at
  most 64 KiB; larger saves and restores are rejected.
- Configuration and executable SDK methods must be called directly; method aliases are unsupported.

The schema itself is described in
[Configuration schema](/plugins/reference/data-contracts#configuration-schema).

## Integration access

`listIntegrations({ provider?, isDisabled?, cursor? })` returns one page of at most 20 of the
execution user's integrations as `{ items, pageInfo }`, the page shape RyotQL rows use.

```ts title="Reading every page"
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { readAllPages } from "@ryot-io/plugin-kit/ryotql";

const activeIntegrations = Effect.fnUntraced(function* (host: ScriptHost) {
  const { items } = yield* readAllPages((cursor) =>
    host.listIntegrations({ isDisabled: false, ...(cursor === undefined ? {} : { cursor }) }),
  );
  return items;
});
```

- An integration's name, provider and settings may be at most 16 KiB together; larger saves and
  restores are rejected.
- Notification channels, triggers, runs, attempts, retry state, logs, idempotency keys and encryption keys are not account-backup data.

## Ingestion setup

The kernel's ingestion setup loads the import-source and integration-provider catalogs and
evaluates the selected item's readiness against the user's settings (and, for an integration
provider, its integration).

- The structured `readiness` contains `ready`, the selected `plan` and `blockReasons`.
- Installation metadata scopes configuration to the exact system or private plugin.
- Picker readiness covers unconditional requirements: the configuration that the source's scripts
  always read and that its `plan.providers` need. Record-stage alternatives never block. Selected settings refine branch and account
  connection requirements, and backend admission rechecks them.
- Refresh the catalog after OAuth success or configuration changes.
- Presence does not validate remote credentials.

Integration providers have a `lot` of `push`, `sink`, `yank` or `browser`. A workflow declares the
sink, yank and [browser](#browser-integrations) providers it runs in its definition's `integrationProviders`, and they may declare a
[plan](#plans). An after hook declares the push providers it pushes to in its own
`integrationProviders`, without a `lot`. `ryot plugin build` derives the manifest's
`integrationProviders` from both.

Each webhook delivery to a sink creates one run. A delivery may send an `Idempotency-Key` header: a
repeat with the same key and body answers the first delivery's run without importing again, and a
different body under the same key is refused with `submission-key-conflict`. A delivery without the
header always creates a run.

A workflow never holds the delivery itself. An operation it calls with its `sourcePayloadHandle` as
the operation's `artifactHandle` reads the unchanged `{ rawBody, contentType }` with
`readWebhookDelivery` from `@ryot-io/plugin-backend-sdk/imports`.

## Browser integrations

A `browser` provider declares what the Ryot browser extension reports to it. The extension runs no
plugin code: it watches pages with its own observers, and the plugin interprets what they report on
the server.

```ts title="A workflow's browser integration provider"
integrationProviders: [
  {
    lot: "browser",
    slug: "browser-playback",
    settingsSchema: { fields: {} },
    observe: { kind: "playback", minimumSeconds: 600 },
    url: "path",
    page: ["title", "headings"],
    recognize: "recognize-page",
    name: catalogMessage("integration-provider.browser-playback.name"),
    description: catalogMessage("integration-provider.browser-playback.description"),
  },
],
```

| Field       | Required | Purpose                                                                                                                                                                |
| ----------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `observe`   | Yes      | `playback` reports videos that last at least `minimumSeconds`; `activity` reports visits with at least `minimumSeconds` of active time. `minimumSeconds` is 0 to 3,600 |
| `url`       | Yes      | How much of a page's address the plugin gets: `host`, `path` (no query) or `full`. Credentials and fragments are never included                                        |
| `page`      | Yes      | The page facts the plugin gets, any of `title`, `headings` and `structured-data` (the page's JSON-LD)                                                                  |
| `recognize` | No       | The slug of one of the plugin's page recognitions, which says what a page shows                                                                                        |

- Every browser provider needs Ryot Pro, so it has no `entitlement` field. Without Pro, the extension
  says so and records nothing for it.
- Ask for the least the plugin needs. Activation review lists the observer, address detail and page
  facts. A new observer, more of the address or another page fact needs approval again; a different
  `minimumSeconds` doesn't.
- A page recognition is a script whose default export is `definePageRecognition({ slug, name, run })`.
  Its `run` gets `{ page }` and returns `null`, or a `label` for the person and a `subject`,
  plugin-owned JSON of at most 8 KiB.
- A plugin that recognizes pages gets their facts only then: nothing is reported from a page it
  answers `null` for, and its observations carry the page's address and the `subject`. Put what your
  workflow needs in the `subject`.
- `BrowserObservation` describes one stretch of time on a page. Its `id` stays the same while it
  lasts, so a later observation replaces an earlier one. A video reports its `state`,
  `positionSeconds` and `durationSeconds` (`null` for a live stream); a visit reports
  `activeSeconds` once, after it ends.

`@ryot-io/plugin-backend-sdk/browser` exports `definePageRecognition` and the `BrowserPage`,
`BrowserObservation` and `BrowserDelivery` schemas, a delivery being the observations one run receives. In an
operation called with the workflow's `sourcePayloadHandle` as its `artifactHandle`,
`readBrowserDelivery` reads them.

## Run reports

Run reports follow the kernel's ingestion report schema.

- Each activity has its own ID, unit, completed count, optional exact total, last advancement and
  wait.
- The `unit` of an activity, outcome or failure is a catalog message people read as the label of a
  count, such as "Workouts". Write a plural noun starting with a capital. Your code identifies what
  is counted by the activity's `id` or the outcome's `recordKind`.
- Batch outcomes count committed records, never transport partitions or provider preparation.
- Issues keep structured reasons and source/operation attribution without credentials, capture
  locators, raw bodies or execution pins.
- Run and issue recipes expose these reports and setup blocking directly.

See [imports](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/imports/README.md)
for capture, expiry, cancellation and recovery lifetimes.
