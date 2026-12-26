---
title: Messages and languages
description: How plugins own translatable text with message catalogs, which manifest fields take catalog keys, and how backend and client code build and render messages.
sidebar:
  order: 8
---

User-facing text crosses every boundary as a message, never as a rendered string. A plugin owns one
message catalog per locale, references keys through a generated typed builder, and lets the kernel
and client render them in the viewer's language.

## Catalogs

A plugin owns one catalog per locale in `shared/messages/<locale>.json`. `en.json` is the source
locale and is required.

- Files use the
  [catalog source format](https://github.com/IgnisDa/ryot/blob/main/packages/i18n/README.md#catalog-compiler):
  ICU MessageFormat strings, or `{ "message", "description" }` entries.
- Give translators a description whenever a message has arguments or ambiguous wording.
- Domain vocabulary (entity kinds, statuses, units) belongs here, never in kernel catalogs.

```json title="shared/messages/en.json"
{
  "entity-schema.task.name": "Task",
  "rejection.review.duplicate": {
    "message": "You already reviewed {title}.",
    "description": "Shown when a person submits a second review for the same item."
  }
}
```

### Keys

Keys are lowercase kebab-case segments joined by dots.

| Text           | Key shape                  | Examples                                                                     |
| -------------- | -------------------------- | ---------------------------------------------------------------------------- |
| Manifest text  | `<section>.<slug>.<field>` | `entity-schema.task.name`, `saved-view.all-tasks.name`, `plugin.description` |
| Other text     | Its area                   | `rejection.review.duplicate`                                                 |
| Property names | `property.<slug>`          | `property.pages`                                                             |

A browse field or table column label that shows a property's name reuses that property's
`property.<slug>` key. It gets its own key only when its text differs, such as a column that adds a
unit.

## The generated builder

`ryot plugin messages` validates the catalogs and writes the typed builder module
`shared/messages.generated.ts` for editors, type checks and local tests (see
[CLI](/plugins/reference/cli#ryot-plugin-messages)).

- Validation uses the kernel's rules: limits, no markup, no currency or unit styles,
  translations matching English arguments, and the
  [copy rules](https://github.com/IgnisDa/ryot/blob/main/packages/i18n/README.md#catalog-compiler)
  for English text (see [Copy and UI](/plugins/authoring/copy-and-ui)).
- It fails on keys that no plugin source references and on `catalogMessage("…")` calls naming
  unknown keys.
- The module is git-ignored. Monorepo plugins run it through their `messages` Turbo task, which
  `check`, `test` and `build` depend on.
- The path is reserved: `ryot plugin build` never sends that file to the compilers. They receive the
  compiled English catalog and generate the same builder from it with `catalogMessagesModule` from
  `@ryot-io/plugin-kit/messages-module`, which decodes the catalog and applies the catalog limits
  first.
- The builder is therefore bounded by the catalog limits and does not count toward the client or
  sandbox source limits, and a plugin can't put code in that file.

```ts title="Building a message"
import { catalogMessage } from "../shared/messages.generated";

catalogMessage("rejection.review.duplicate", { title });
```

`catalogMessage` returns a `LocalMessage`. Keys and parameters are typed from `en.json`, and the
kernel stamps the plugin's namespace wherever it stores or serves the message, so a plugin can only
reference its own catalog.

### Dates and times

| Value                                                        | Message style                                      | Builder argument                                               |
| ------------------------------------------------------------ | -------------------------------------------------- | -------------------------------------------------------------- |
| A day without a time of day, such as a due date              | `{date, date, calendar-medium}`                    | A `YYYY-MM-DD` string; narrow one with `isCalendarDate`        |
| An instant                                                   | `date` and `time` styles                           | A `Date`                                                       |
| An instant that belongs to a place, such as a scheduled time | `{at, date, zoned-medium} {at, time, zoned-short}` | `{ date: Date, timeZone }` (`ZonedDateTime`) with an IANA zone |

- A calendar date renders the same day in every time zone.
- A zoned instant renders in its own zone rather than the reader's.
- `isCalendarDate` comes from `@ryot-io/plugin-kit/messages`.

### Select codes

`SelectCodes<Catalog, Key, Argument>` from `@ryot-io/plugin-client-sdk` is the code union of a
`select` argument, with `Catalog` from the generated module, so client code that passes codes around
never repeats them.

## Manifest text

Manifest display text accepts only `ManifestText`, a key without arguments. Pass
`catalogMessage("…")`.

| Takes `ManifestText`                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------- |
| `metadata.name` and `metadata.description`                                                                                   |
| The `name` of entity, event, relationship and signal schemas, saved views, calendar sources, providers and OAuth providers   |
| Integration provider and import source `name` and `description`                                                              |
| Import `exportHelp.steps`                                                                                                    |
| Browse field, choice and sort labels                                                                                         |
| The table column labels of kernel-rendered saved views                                                                       |
| `client.collectionPages` labels, `client.exports.*.sections.*.name`, and `client.assistantStarters`                          |
| `client.trackers.*.name`                                                                                                     |
| Property schema labels, hints and choice labels (see [Property schemas](/plugins/reference/data-contracts#property-schemas)) |

- Calendar captions are row text from `catalogRowText` (see
  [Calendar sources](/plugins/reference/manifest#captions)), whose message must declare exactly the
  bound arguments.
- `ryot plugin build` fails when manifest text names a missing key or a message whose arguments
  differ, and installation repeats the check.

Model-facing text stays English: operation and query titles and descriptions,
`agentInstructions`, cron and bootstrap descriptions, and hook and script names.

## Backend rejections

Backend code rejects an operation with a message from its own catalog:

```ts title="backend/operations/review-create.sandbox.ts"
reject(catalogMessage("rejection.review.duplicate", { title }));
```

The same applies to every other text a plugin's backend hands to the kernel. A before-stage policy
rejects with `{ action: "reject", reason: catalogMessage("…") }`.

- Enumerated values that shape the sentence, such as a status or a content kind, are `select` codes.
- Names and provider-supplied values are string parameters.
- Operation outputs that the plugin's own client renders also carry `LocalMessage`s.

`@ryot-io/plugin-kit/messages` exports the `Message`, `LocalMessage` and `DisplayText` schemas and
the `isMessage` predicate. Names the kernel serves, such as an entity schema's `name` selected
through a recipe, are stamped `Message`s: select them with the `Message` schema and render them,
rather than keying copy by slug.

## Client rendering

| Need                                                          | Use                                                                                                   |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Render the plugin's own messages                              | `useMessages(PLUGIN_PACKAGE_ID, catalogMessage)`                                                      |
| Render a `LocalMessage` the backend returned                  | `useLocalMessage(PLUGIN_PACKAGE_ID)`                                                                  |
| Pass text the host renders (`DisplayText`)                    | `useStampedMessages(PLUGIN_PACKAGE_ID, catalogMessage)`, or user-authored text such as an item's name |
| Render an operation rejection or a contract error's reason    | `formatError(t, error, fallback?)` from `@ryot-io/plugin-client-sdk/react`                            |
| Render an entity schema's served name from its owner and slug | `useEntitySchemaName()`                                                                               |

- `useMessages` returns a builder that renders text in the viewer's locale and also accepts the
  kernel's generic button, status and yes/no words (`common.action.cancel`, `common.status.saving`,
  `common.value.yes` and the rest of the list in the
  [client SDK README](https://github.com/IgnisDa/ryot/blob/main/packages/plugin-client-sdk/README.md#messages-and-locale)).
  Use them instead of copying them into the plugin catalog. `ryot plugin messages`,
  `ryot plugin build` and installation reject a catalog that defines one of those keys.
- Text the host renders instead of the plugin is passed unrendered. `PluginScreenFrame` and
  `usePluginTitle` titles are `DisplayText`. Background-submission `label(input)` and the device
  `return-shortcut` label are `LocalMessage`s that the host stamps with the plugin's namespace.
- While the host reloads plugin catalogs, the bridge lists them as `pendingNamespaces`, and their
  missing messages render the neutral loading text.

See [Messages And Locale](https://github.com/IgnisDa/ryot/blob/main/packages/plugin-client-sdk/README.md#messages-and-locale)
in the client SDK README for details.

The build compiles the catalogs and generates the `en-XA` pseudo-locale; a server installing a
private plugin compiles them from the archive's catalogs itself. Installation re-checks their limits
before the kernel serves them.

## Testing messages

| Test                     | Helper                                                                                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compile the catalog      | `compilePluginCatalog(packageRoot)` from `@ryot-io/plugin-kit/testing`                                                                                                       |
| Backend rendering        | `englishRenderer(catalog)` from `@ryot-io/plugin-backend-sdk/testing`                                                                                                        |
| Notification automations | `signalAutomationInput({ signalSchemaSlug, properties, ... })` from `@ryot-io/plugin-backend-sdk/testing` builds the input a signal emission hands a notification automation |
| Client rendering         | `testPluginText` from the client SDK testing module                                                                                                                          |

## Languages

`@ryot-io/plugin-kit/languages` exposes the shared language catalog:

| Export                     | Purpose                                                     |
| -------------------------- | ----------------------------------------------------------- |
| `canonicalLanguageCode`    | Code normalization                                          |
| `canonicalLanguagePattern` | Validation pattern                                          |
| `languageName`             | English display names                                       |
| `languageCodeForIso6393`   | Converts a code to its ISO 639-3 three-letter form for APIs |

It is an independent neutral import and a shared sandbox runtime dependency, so unrelated schema
consumers do not bundle the catalog into each script. The catalog lists every language there is, so
keep it out of client code: `useFormatters().displayNames({ type: "language" })` names a code in the
reader's own language and loads nothing. Provider-specific codes stay plugin-owned.
