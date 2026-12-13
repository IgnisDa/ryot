# Contract

`@ryot-io/contract` is the client-safe HTTP boundary: Effect Schema payloads, operations, generic wire schemas, plugin manifests, authentication middleware, wire-safe primitives, and failure data. The backend implements it; clients consume it without backend or runtime dependencies.

The iframe bridge, client artifact format, client source policy, and shared client-plugin capabilities belong to `@ryot-io/plugin-client-contract`.
The [instance contract](../instance-contract/README.md) owns the account admin API and Pro-key
verification schemas shared with the website.

## Client Pages And Manifests

A plugin's declarative client surface names public exports, routes, entity detail/presentation
exports, and the plugin-owned home view. Public source exports components or presentation
definitions; generated compiler code owns application bootstrap.

### Releases and manifest compatibility

`modules/system/version` reads Ryot versions: npm package versions (`11.0.0`, `11.1.0-beta.1`,
`11.0.1-develop.5.gabc`) and the `git describe --long` value a build reports (`v11.0.0-5-gabc`),
which it reads as the develop version published from that commit: the next patch after a stable tag,
or the prerelease extended with `develop.<commits>.g<commit>` after a prerelease tag, so develop
builds order after their prerelease and before the next one. A trailing `-dirty` is ignored.
`compareVersions` orders them by semantic version precedence, ignoring a develop version's commit, and
`versionCompatibility(built, running)` is the one compatibility rule: the same major and not newer.
A newer build answers `ryot-upgrade-required` with the release it needs, an earlier major
`rebuild-required`. A running `WORKSPACE_VERSION` (`0.0.0`, every workspace's version in a checkout)
or a running value that is not a version (`unknown`, a self-built image) runs everything; a build at
`WORKSPACE_VERSION` runs nowhere else, so an archive built in a checkout never installs on a released
server.

`/system/config` reports the server's `version` and `minimumClientVersion`, the oldest client
release it supports: `minimumClientVersion(release)` is `<major>.0.0-0`, every build of the server's
major including prereleases, and `0.0.0-0` when the server runs as a checkout or doesn't know its
release. Every release keeps reporting both, so clients decode only these fields before anything else:
`modules/system/client-compatibility`'s `readServerCompatibility` decodes them as
`ServerCompatibility`, where the minimum is optional so a server that reports only its version is
still compared by it. `clientCompatibility(client, server)` is the client rule: a release below the
minimum needs an app update (`client-update-required`); a client whose major and minor are newer than
the server's needs a server update to the first release of the client's minor
(`server-update-required`, such as `11.6.0` for an `11.6.2` app on `11.5.9`); any patch or prerelease
of the same minor is compatible. Checkout (`isWorkspaceVersion`), develop (`isDevelopVersion`) and
unversioned client builds are always compatible, and so is any client on a server that runs as a
checkout or doesn't know its release.

The client rule depends on one promise about this contract: patch releases never add an endpoint or a
response field that clients rely on. New client-facing API ships in minor releases.

The built `PluginManifest` records `ryotRelease`, the version of the `@ryot-io/cli` that built it;
authored manifests never declare it. `modules/plugins/manifest-upgrade` owns the one decode of a
manifest kept outside the database (archives, retained plugin revisions, backups):
`pluginManifestCompatibility` applies the rule to the release a manifest records (none means a
rebuild), and `upgradePluginManifest` brings the manifest from that release to the current shape (the
identity while every release writes the current shape) before validating it.

### Network access

`modules/plugins/http-origins` owns `httpRequestOrigin`, the one origin normalization shared by
manifest origins (`httpOrigins`, `httpRateLimits`), request URLs and the servers people enter, the
`*.` wildcard entries `httpOrigins` accepts (`httpOriginPattern`, matched by `httpOriginAllows`),
and the `server-url` field helpers. The manifest's `pluginNetworkAccess` combines a plugin's declared
origins with the keys of its `server-url` fields in configuration, integration provider settings and
import inputs, the only schemas that accept the format.

Saved views store a renderer reference, settings, and optional named RyotQL data sources. Client-page
HTTP routes prepare pages by saved-view slug or plugin route, issue reusable authenticated artifact
grants, and check prepared-page freshness separately. Static artifact requests
use the grant and immutable artifact hash; plugin catalog entries do not select or serve artifacts.

### Display text

- `modules/plugins/manifest-text` defines `ManifestText`, the only schema for manifest display
  fields: a `{ key }` reference without arguments into the declaring catalog. `manifestTexts`
  lists every display field of a manifest with its path, and with the argument names its message
  must declare exactly (none unless listed); `manifestKernelMessages` lists the kernel messages that
  kernel-provided schema building blocks embed. `modules/plugins/manifest-text-issues` exports
  `manifestTextIssues(manifest, englishCatalog)`, the one check shared by `ryot plugin build` and
  installation: manifest text names a plugin key with exactly its declared arguments, and every
  embedded kernel message (including nested ones) names an English kernel key whose argument names
  and kinds its parameters match. It is a separate module because it loads the English kernel
  catalog.
  `testing` exports `manifestCatalogs(manifest, texts?)`, an `en` catalog covering every manifest
  text for tests, rendering `texts[key]` (default the key) followed by the declared arguments.
- Shared shapes that both plugins and users author keep `DisplayText` (`FilterChoice`,
  `SavedViewTableColumn`, `BrowseSort`), and their plugin-authored manifest variants take
  `ManifestText`: `AuthoredBrowseField` and `AuthoredSavedViewTableColumn`, built from the same
  text-parameterized schema factories. Definitions resolve them with the owner's namespace
  (`resolveBrowseField`), so stored browse fields (`BrowseField`) carry `Message` labels.
- `PropertySchema<Text>` is parameterized by its display text. Property and choice `label` and the
  optional `hint` are display text; forms show the hint as help. A static choice with
  `kind: "region"` has no label: its value is an ISO 3166-1 alpha-2 or UN M49 region code, and
  clients name it in the viewer's locale and sort region choices by that name. `description` is English
  documentation for models and developers and is never rendered in forms. Manifests use
  `AuthoredPropertySchema`, whose text is `AuthoredSchemaText`: `ManifestText`, or a kernel message for
  kernel-provided building blocks such as `schema/core` fields and review, integration and data
  import fields. `stampPropertySchema` resolves manifest text with the plugin namespace and keeps kernel
  messages; `mapPropertySchemaText` renders text, such as `formatForModel` for model-facing JSON
  Schema. RyotQL parameter labels are `DisplayText` in `RyotQLDocument`, which users and the
  HTTP API author. Documents authored in plugin or kernel code are `PluginRyotQLDocument`, whose
  parameter text is `AuthoredSchemaText`: declared `queries`, saved-view `dataSources` and recipes
  sent inline. `manifestTexts` lists the labels of declared documents. `stampRyotQLDocument` stamps
  them like `stampPropertySchema`, and `resolvePluginDocument` also binds `self` references to the
  installed plugin.
- `modules/ryotql/row-source` defines `RowText` and `AuthoredRowText`: a message whose arguments
  are bound by name to row output fields, such as a calendar source `caption`. Queries yield codes
  and numbers; the message's `select` turns codes into text.
  Model-facing manifest text (operation and query titles and descriptions, assistant
  instructions, hook, cron and script names) stays English.
- Served definition names are stamped `Message`s (`@ryot-io/i18n`): the plugin ID, or `kernel` for
  kernel definitions, is the namespace. Text a user can rename, such as saved view names, is
  `DisplayText`: a message until the user renames it, then user-authored text.
- `GET /plugins/messages/:locale` returns one locale's catalogs of the caller's listed plugins;
  a plugin inspection's review returns the archive's catalogs for its manifest text, and the active
  revision's catalogs for the removed types and properties its data impact names.
- `modules/plugins/activation-review` turns a `PluginActivationReview` into rows of text wherever a
  review is shown: `registerReviewCatalogs` registers the review's candidate and active-revision
  catalogs, and `activationReviewRows` describes each change and data impact with `plugin-review.*`
  kernel messages, naming other plugins through the caller's lookup. The client approval screens
  and MCP confirmations share it. A review carries `activeVersion`, the version it updates, only
  when it updates a revision.

### Plugin workspaces

`modules/plugins/workspaces` holds the schemas of a private plugin's authoring workspace that agent
tools and first-party routes share: the `PluginDraftRevision` fence each draft write increments,
`PluginWorkspaceDraft` and `PluginWorkspaceBuild` results, `PluginWorkspaceActivation` outcomes,
the `PluginDraftIdentity` a draft preview names, the `PluginTemplateName`s a workspace starts
from, and preview captures: the `PluginCaptureLayout`, the `SavePluginCaptureBody` JPEG bounded by
`PLUGIN_CAPTURE_MAX_BYTES` and `PLUGIN_CAPTURE_MAX_EDGE`, and the stored `PluginCapture`.

## Failure Contract

| Layer              | Owner           | Contract                                                     |
| ------------------ | --------------- | ------------------------------------------------------------ |
| Transport category | Shared boundary | Classifies the protocol outcome.                             |
| Failure reason     | Owning module   | Stable kebab-case code plus structured JSON-safe parameters. |

Expected application failures use both layers when the module can describe the rule. A transport category does not replace a domain reason. Codes are wire identifiers, not display text; parameters contain only data needed for recovery or client-owned copy.

Unexpected causes stay in backend logs. Raw compiler or runtime diagnostics are allowed only on explicit plugin-author, admin, and test surfaces. Normal APIs must not expose causes or diagnostic prose.

Persisted workflow failures retain the structured category, code, and parameters. Localized copy is never persisted. This policy intentionally has no compatibility message fields, prose parsers, or backfills.

Clients decode the contract and exhaustively handle typed variants. Tests assert categories, codes, and parameters, not backend English.

### Message reasons

- `errors.ts` boundary errors (`BadRequest`, `NotFound`, `Conflict`, `RateLimited`, `InternalError`,
  `SubmissionExpired`), `EntityEditorRefused` and `PluginOperationRejected` exist only to select an
  HTTP status. They share `contractErrorFields`: a single `reason: Message` (`@ryot-io/i18n`) whose
  key is the code and whose params are the parameters. Helpers such as `badRequest` accept only
  messages. Their `Error.message` is empty; `messageReasonOf` reads an error's message reason and
  `unknownToMessage` reports its key.
- `ValidationFailed` adds `issues: { path, issue }[]`, where `issue` is a closed
  `ValidationIssueCode`. `schemaValidationFailed` derives it from an Effect Schema issue;
  request decoding failures return it with HTTP 400.
- A sandbox reports a `SandboxBoundaryReason`, whose `operation-rejected` reason carries the
  plugin's `LocalMessage`. Where
  the backend records a sandbox failure, `stampBoundaryReason` stamps the run's catalog namespace (dropping a rejection from a run without one), so
  `SandboxRunError` and backend execution results carry a `StampedSandboxBoundaryReason`.
  `boundaryReasonMessage` maps each stamped reason to its message: the plugin's own message for an
  operation rejection, a kernel message otherwise. The code union stays the machine-readable
  classification. `PluginOperationRejected` carries the stamped rejection message.
- A before-stage policy rejects with a `LocalMessage` from its owner's catalog. The kernel stamps the
  policy owner's namespace, and the `policy-rejected` reason of `PolicyRejected`
  (`modules/changes/policies`), like a `skipped_by_policy` event outcome, carries that `Message`.
  Every write route that runs policies declares `PolicyRejected` (400, with one `PolicyFailureReason`)
  and `PolicyUnavailable` (503, a policy that could not run for want of capacity).
- `DbError`, `SandboxRunError` and `TimeoutError` are internal: their `message` is a diagnostic and
  never reaches a client.
- A contract test walks every `RyotHttpApi` error schema and fails on string fields named like text
  (`message`, `detail`, `title`, …) outside its explicit list of plugin-author diagnostics.

## Query Language And PropertySchema

`modules/ryotql/authored` defines stored/inline documents with parameter declarations, controls,
placeholders, saved entity sources, and cursor-free default/maximum limits. `modules/ryotql/language`
is the executable grammar and response format. They share scalar grammar machinery; binding is in
`@ryot-io/ryotql/binding`. Keep authored types out of planners/executors.

`modules/ryotql/request` defines inline, saved-view, plugin-package and plugin-draft execution sources,
request arguments/filter/sort/pages, visitor requests and describe request/response schemas. All
Authenticated RyotQL execution HTTP payloads use `ExecutionRequest`; the backend loads sources
under the caller's authority before binding. Plugin and kernel code send `PluginExecutionRequest`
and `PluginDescribeRequest`, whose inline document is a `PluginRyotQLDocument`; the trusted side
that knows the authoring namespace converts them with `stampExecutionSource`. Publication visitors use `VisitorRequest` and
`VisitorDescribeRequest`, naming only one of the publication's declared queries, without execution sources
or inline documents. Describe routes return normalized strict parameters and resolved control
choices. Query responses carry optional generic `execution` metadata (`now` in epoch milliseconds
and the account `timeZone`) captured from the same context used to bind expressions. Reporting
consumers require this metadata, including for empty results.

`schema/property-schema-definition` owns generic definition/rule validation. `modules/ryotql/parameters`
adds the parameter subset and `bindArguments`, which delegates values, defaults and conditional rules
to `parsePropertyValuesSafe` and rejects undeclared keys. `entity-source` string references name
saved selections; loading them is an authority-aware backend responsibility.

`parsePropertyValuesSafe` also rejects a property document larger than
`PROPERTY_DOCUMENT_MAX_BYTES` as JSON, the single bound on the size of user content; schemas carry
no length or count limits for user-authored text and lists. A `string` property may list
`suggestions`, values clients offer while still accepting any text; `schema/suggestions` holds the
shared case-insensitive helpers for remembered suggestion lists.

`schema/property-schema-inference` exports `PropertySchemaInput` and `PropertySchemaValue` for literal declaration
inference. Required inputs with defaults may be omitted; bound values include defaults. Optional
values can be null. Conditional rules still require runtime validation.

`schema/property-schema-json-schema.propertySchemaJsonSchema` emits JSON Schema Draft 2020-12 for expressible
constraints: object policies, scalar bounds/patterns/formats, arrays, static choices, suggestions as
`examples`, defaults,
conditional required rules and visibility. Materialize dynamic choices first. Query tool schemas
must convert `{ ...parameters, unknownKeys: "strict" }`, matching argument binding. JSON Schema
provides input/output descriptions; normalization, reference authority, managed assets, time-zone
membership and business rules remain authoritative Effect validation.

The pages module defines client-page preparation and documents. `pages/read-only-frame` defines the
`ryot-read-only-frame` request header, which a draft preview frame sends with every request, and the
`ReadOnlyFrame` error (403) that every write endpoint and operation invocation returns for it.

## Publications

`modules/publications/schemas` defines `PublicationDefinition` as `{ page, arguments, mode }`.
`PublicationPageReference` selects `{ kind: "kernel", name: "publication" }` or
`{ kind: "plugin-route", scope, packageId, path }`; `PublicationMode` is `live` or `snapshot`. Create and republish bodies
include this definition alongside title, description, icon and owner-name settings. Link and session
contracts remain separate from the definition.

Owner arguments are partial bindings. `modules/ryotql/parameters.bindPartialArguments` validates
explicit values with the same PropertySchema definitions, normalization and conditional rules as
`bindArguments`, while allowing absent required parameters and returning only explicitly supplied
keys. Defaults participate in validation but do not become owner bindings. At execution the backend
must overlay owner bindings on visitor arguments, then use full `bindArguments` to apply defaults and
validate required values. Share intents use `modules/ryotql/entity-source.EntitySourceReference`;
the host converts that intent to the kernel publication page and an encoded source argument.

`PublicationStatusResponse` is ready (with optional `itemCount`) or needs-attention with a
`PublicationReadinessIssue`: page-unavailable, dependency-unavailable (package reference),
source-unavailable, bindings-invalid (PropertySchema issues), or snapshot-needs-refresh. Owner
bad requests use the same readiness reasons. Visitor unavailability exposes reason codes without
owner diagnostics. Visitor presentation includes `mode`, also available as `context.settings.mode`. Visitor presentation counts are optional; contexts carry no query documents and
select either the kernel publication renderer or the published plugin's renderer.

These contracts define no snapshot storage, snapshot navigation policy, or live-page revision policy.

Sandbox subjects include a user-scoped `agent` with its access class. The generic host capability
vocabulary includes `invokeCapability`; backend owners resolve capability IDs, validate authority
and gate writes. These wire shapes do not confer plugin ownership.

## Assistant

`modules/assistant/contract` registers `AssistantGroup`: `renameConversation`, `deleteConversation`,
`submit`, `interrupt`, `decide`, `answer`, `providerMetadata`, `configureProvider` and
`deleteProvider`. Renaming, submission, interruption and deletion explicitly allow demos; services
restrict their tools to read-only behavior. Approval and provider configuration are demo-protected. A submission carries text, a preview capture's plugin and capture IDs, or both. Submission without a conversation ID creates one titled from the message. It returns
only the conversation and turn IDs and uses a caller request ID, unique per user, for replay. Decisions fence a tool-call
revision. Provider key omission retains the stored key; deletion removes the entire user override.

`modules/assistant/schemas` owns conversation/turn/message schemas, tool calls (agent tools from
`schema/agent-tool`, `unknown-tool` calls to names the model invented, and the pinned
`schema/capability` calls `execute` makes), approvals, plugin-preview parts using `PluginDraftIdentity`, and `preview-capture` parts naming a capture with its plugin, draft revision and layout. Shared bounded results live in `schema/tool-result.AgentToolResult`.
Provider metadata reports key presence only. No key is part of a persisted-history read model.
