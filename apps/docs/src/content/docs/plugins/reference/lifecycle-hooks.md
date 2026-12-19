---
title: Lifecycle hooks
description: Before-policies and after-hooks, their targets, input projections, decisions, batching, retries and causation, plus the plugin installation lifecycle.
sidebar:
  order: 6
---

Lifecycle hooks let a plugin react to writes. A before hook (a policy) can allow, reject or transform
a submitted mutation before it is written. An after hook (an automation) runs as a job after a write
commits and may return its own changes.

## Declaring hooks

Each `defineAutomation` (an after hook) and `defineAutomationPolicy` (a before hook) declares its
hook with a `trigger`. `ryot plugin build` derives the manifest's `hooks` from these definitions,
and fails when the authored manifest declares `hooks`.

- A hook's slug is its definition's slug, and its identity is `(pluginId, slug)`. Keep the slug
  stable when changing its targets, order or metadata.
- Every target names the [owner](#target-owners) of the schemas it names. Event targets name both
  their entity schema and event schema.
- There are no wildcards or expression rules.

```ts title="backend/automations/ensure-membership.sandbox.ts"
// "item" must be a declared entity schema.
export default defineAutomation({
  slug: "item.ensure-membership",
  name: "Ensure library membership",
  retry: { maxAttempts: 3, initialDelayMs: 1000, maxDelayMs: 60000, externalIdempotency: "none" },
  trigger: {
    inputProjection: {
      entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
      providerEntityImport: true,
    },
    targets: [
      {
        owner: { kind: "self" },
        resource: "entity",
        operation: "create",
        entitySchemaSlug: "item",
      },
      {
        owner: { kind: "self" },
        resource: "provider-entity-import",
        operation: "complete",
        entitySchemaSlug: "item",
      },
    ],
    causationSources: ["api", "import", "integration"],
  },
  run: ({ automation }) => Effect.succeed({}),
});
```

| Field                      | Hook   | Meaning                                                      |
| -------------------------- | ------ | ------------------------------------------------------------ |
| `trigger.targets`          | Both   | At least one [target](#hook-targets)                         |
| `trigger.inputProjection`  | Both   | The [input](#input-projections) the hook receives            |
| `trigger.metadata`         | Both   | Optional JSON handed to the script as `hookMetadata`         |
| `trigger.causationSources` | Both   | Optional [causation](#causation) filter                      |
| `trigger.position`         | Before | Order among policies; omitted means 1000                     |
| `trigger.batchFrequency`   | Before | Event targets only: `item` (default) or `once-per-subject`   |
| `trigger.executionScope`   | After  | [`user` or `global`](#execution-scope); omitted matches both |
| `trigger.frequency`        | After  | `item` (default) or `batch`                                  |
| `trigger.batchMaxItems`    | After  | 1–1000; requires `frequency: "batch"`                        |
| `retry`                    | After  | [Retry policy](#retries)                                     |

An after hook may also declare `integrationProviders`, the push
[integration providers](/plugins/reference/imports-and-ingestion) whose integrations it pushes to.

## Hook targets

| `resource`               | Operations                   | Stages | Names                                    |
| ------------------------ | ---------------------------- | ------ | ---------------------------------------- |
| `entity`                 | `create`, `update`, `delete` | Both   | `entitySchemaSlug`                       |
| `event`                  | `create`, `update`, `delete` | Both   | `entitySchemaSlug` and `eventSchemaSlug` |
| `relationship`           | `create`, `update`, `delete` | Both   | `relationshipSchemaSlug`                 |
| `provider-entity-import` | `complete`                   | After  | `entitySchemaSlug`                       |
| `signal`                 | `emit`                       | After  | `signalSchemaSlug`                       |

- Import completion remains a fact even when the global entity already exists.
- `signalSchemas[].notificationHookSlug` names an after hook that targets that signal.

### Target owners

| `owner`                                 | Schemas                                            | Targets                                          |
| --------------------------------------- | -------------------------------------------------- | ------------------------------------------------ |
| `{ kind: "self" }`                      | The plugin's own                                   | Every target                                     |
| `{ kind: "kernel" }`                    | The kernel's, such as `collection` and `member-of` | `entity`, `event` and `relationship` after hooks |
| `{ kind: "package", scope, packageId }` | A dependency's, named in `dependencies`            | `entity`, `event` and `relationship` after hooks |

```ts title="An after hook on collection memberships"
{
  stage: "after",
  executionScope: "user",
  targets: [{
    owner: { kind: "kernel" },
    resource: "relationship",
    relationshipSchemaSlug: "member-of",
    operation: "update",
  }],
}
```

- A target on kernel or dependency schemas belongs to a user after hook: it must declare
  `executionScope: "user"`. Before hooks and signal and import targets name only the plugin's own
  schemas.
- A kernel target must name a kernel schema. Editing a collection membership's properties, such as
  its notes, is a `member-of` `update`.
- A dependency target matches the user's installed and visible plugin with that package. When the
  user has no such plugin, or the dependency no longer declares the schema, the target matches
  nothing; a missing schema marks the plugin as needing an update.
- A run keeps the owners its targets matched when the write happened. If the user hides or removes
  that dependency before the run starts, the run is skipped.
- A hook keeps its own plugin's write authority. It must not extend kernel schemas or write another
  plugin's domain data.
- Names alone never select an owner: a plugin's own schema named `collection` is a separate target
  from the kernel's.

## Input projections

Hooks receive a deterministic projection of the complete immutable trigger retained by the kernel.
Projection changes only the sandbox input; it never removes evidence from the retained trigger.

Each trigger must declare `inputProjection`. At least one resource is required, names are trimmed
and unique, and undeclared resources fail closed rather than receiving a complete payload. Every
resource a hook targets must be declared in its projection.

```ts title="After-automation projection shape"
inputProjection: {
  entity?: { properties: string[]; compareProperties: Comparison[]; parentEntityProperties: string[] };
  event?: { properties: string[]; compareProperties: Comparison[] };
  relationship?: { properties: string[]; compareProperties: Comparison[]; parentEntityProperties: string[] };
  providerEntityImport?: true;
  signal?: { properties: string[] };
}
```

```ts title="Policy projection shape (deliberately smaller)"
inputProjection: {
  entity?: { properties: string[] };
  event?: { properties: string[] };
  relationship?: { properties: string[] };
}
```

| Option                   | Effect                                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `properties`             | Selects keys from each projected `draft`, `before`, `after` or signal property map. All non-property identity and operation fields remain present. |
| `parentEntityProperties` | Independently selects `population.parentEntity.properties`; other population fields remain present.                                                |
| `compareProperties`      | Produces a sorted `changedProperties` list on update requests and changes, including items in projected batches.                                   |

Comparison kinds:

- `json` uses canonical JSON equality, including array order and multiplicity.
- `unordered-array` compares arrays as sets of canonical JSON elements, ignoring order and duplicate
  multiplicity. Non-arrays use JSON equality.
- Missing and present values, including `null`, remain distinct.
- Compared properties need not also be selected into snapshots.

## Before hooks

Before hooks use `defineAutomationPolicy`.

- They apply to submitted mutations, never to provider population, whose data the provider's
  `details` script shapes.
- They run sequentially by `(position, pluginId, hookSlug)`; omitted `position` means 1000.
- The compiler and runtime allow only the policy-safe host surface: `executeRyotql`,
  integration/config/preference/user-settings reads, cache reads, and diagnostic `log`/`span`.

### Policy input

Each run receives shared automation metadata and optional immutable references with per-item
projected request snapshots:

```ts title="Policy input"
{
  automation: { /* hookSlug, causation, occurredAt, executionUserId, hookMetadata?, references */ },
  items: [{ itemIdentity, payload }],
}
```

`references` maps each event's entity and session entity to its schema, the properties the
projection names and `created`. Policies run before the change is written, so a RyotQL read finds
nothing related to an entity the change creates; `created` is `true` for those.

A policy call has no run or trigger, so its metadata carries no `runId` or `triggerId`.
`executionUserId` is the user the run acts for (the actor), or null for a global write; see
[Automation input](#automation-input).

### Decisions

Return a decision for each item, matched by its identity:

```ts title="Policy output"
{
  items: [{ itemIdentity, decision }];
}
```

| Decision                         | Effect                                                                                                                 |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `{ action: "allow" }`            | Accept the item as submitted                                                                                           |
| `{ action: "reject", reason }`   | Reject the write; `reason` is a `catalogMessage(...)` (see [Messages](/plugins/reference/messages#backend-rejections)) |
| `{ action: "transform", patch }` | Change the draft before it is written                                                                                  |

`decideEachPolicyItem(input, decide)` from `@ryot-io/plugin-backend-sdk/automation` builds this
output when each item is decided on its own: it calls `decide` in item order with the shared
`automation` metadata and that item's `payload`. `setDraftProperties("event", set)` (or `"entity"`)
is the transform decision that sets properties without removing any.

The request snapshots and references are read-only. Calculating values does not write them to
source; changes require an explicit transform decision. No domain writes, HTTP, signals,
notifications, cache writes, persistent claims, child workflows or filesystem grants are allowed.

### Transform patches

A patch must name the current resource and contain a non-empty draft patch.

| Resource                   | May patch                                      |
| -------------------------- | ---------------------------------------------- |
| Entity create/update       | `name` and properties                          |
| Relationship create/update | Properties                                     |
| Event create/update        | Properties, `sessionEntityId` and `occurredAt` |

- Event identity and schema fields are immutable, and delete transforms are rejected.
- A properties patch is `{ remove: string[], set: Record<string, JsonValue> }`. Names are unique,
  `set` and `remove` can't overlap, removal runs before set, and an empty patch is invalid.
- The kernel applies accepted patches in hook order, projects that updated request for the next
  policy, keeps operation, scope and target identity fixed, and validates the final draft with its
  `PropertySchema` before writing.

:::note[Rounding]
Numeric `PropertySchema.normalize` remains schema decoding behavior; hooks must not round the properties
they receive or pass through. A hook that derives values may round its computation inputs and results
to the declared property scales so that derived values and comparisons match what the schema stores.
Share those scales with the property definitions instead of repeating literals.
:::

### Batching and failures

- Only before-event hooks may set `batchFrequency: "item" | "once-per-subject"`; omission means
  `item`. For event-create batches, `once-per-subject` runs on the first eligible item for each
  deterministic subject key.
- Before hooks have no `retry` field.
- A policy is called once per command with every item it targets and leaves no automation history.
- A policy that can't run for want of capacity makes the write fail as unavailable (HTTP 503). Any
  other policy failure fails it with `policy-execution-failed` (HTTP 400). Neither creates a
  mutation.
- Resubmission is a new command; delayed automatic and manual policy retry are not allowed.

## After hooks

After hooks use `defineAutomation`.

### Automation input

The `automation` input contains `triggerId`, `runId`, `hookSlug`, `causation`, `occurredAt`,
`executionUserId`, optional `hookMetadata`, and the projected `payload`. Narrow on
`payload.category`, `payload.resource` and `payload.operation` before reading its data.

`executionUserId` is the actor: the user the run acts for, or null for a run on global data. A
hook's changes are written as that user and in that user's own data. Don't read it as the owner of
the rows the payload or your queries name; queries report that as
[`ownership`](/plugins/reference/queries#ownership).

### Results

- An after hook returns `{ changes? }`. The kernel commits the change set in the same transaction
  that records the run's success, under the hook's causation and root budget, so a retried run
  never commits twice.
- Signals and notifications are `changes.signals` and `changes.notifications`.
- After hooks run concurrently and independently. Dependent steps belong in one script or plugin
  workflow.
- The write that triggers an after hook queues it as a job when it commits. The response never waits
  for it, and a failure does not roll back committed source data.

### Execution scope

An after hook may declare `executionScope: "user" | "global"`; omission matches both, except that a
hook with kernel or dependency targets must declare `user`. The kernel
compares it against the run's `executionUserId`, so a `user` hook is never planned for a global write
and a `global` hook is never planned for a user-scoped one. Per-recipient signal hooks keep working
because each recipient's run carries that user.

### Batch frequency

After-hook `frequency` defaults to `"item"`; `"batch"` requires entity, event or relationship
targets.

- Item and batch hooks match separate triggers.
- A batch matches when any item matches, but receives projected `payload.items` with
  `operation: "batch"` and must filter the items itself.
- Large writes produce deterministic chunks, so processing must remain idempotent per item.
- `batchMaxItems` may be 1–1000. The lowest matching pinned hook or global limit applies, not limits
  from unmatched hooks.
- Projected invocations must also fit 64 KiB and may be chunked smaller. Complete evidence is still
  retained independently of the projection.

### Retries

Omitted `retry` means
`{ maxAttempts: 1, initialDelayMs: 1000, maxDelayMs: 60000, externalIdempotency: "none" }`.

| Field                 | Rule                                        |
| --------------------- | ------------------------------------------- |
| `maxAttempts`         | 1–10, including the first attempt           |
| `initialDelayMs`      | 1–3,600,000                                 |
| `maxDelayMs`          | 1–86,400,000, and at least `initialDelayMs` |
| `externalIdempotency` | `none` or `run-id`                          |

- Exponential delays double from `initialDelayMs` up to `maxDelayMs`.
- An attempt cut short by a server crash does not count: it runs again once the server restarts, so
  a hook may run more than once even with `maxAttempts: 1`. A run that was underway during three
  crashes fails.
- Only kernel-classified infrastructure failures are retryable. Schema failures, missing retained
  artifacts and business failures are terminal.
- HTTP uncertain outcomes are terminal unless the hook declares `externalIdempotency: "run-id"`.
- Automatic retries require that declaration when the hook's reachable executable dependencies use
  `httpCall`, including delegated effects.
- Declare it only if the external operation supports deduplication and receives `automation.runId`
  as its idempotency key. All attempts share that logical run ID; external exactly-once delivery is
  not guaranteed.

## Causation

`causationSources` optionally limits a hook to writes from `api`, `import`, `integration`,
`bootstrap`, `provider-refresh`, `automation` or `scheduler`.

- Kernel-owned causation carries execution, root and parent attribution, depth, lane and source
  context.
- Child writes keep the root, derive parents from the trusted run and increment depth. Plugin input
  can't choose parentage.
- Budget-blocked policies reject writes. Blocked after-hook planning preserves committed mutations.

See [automations](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/automations/README.md).

## Installation lifecycle

- Ingestion validates a complete prospective registry, persists immutable content-addressed
  scripts, and atomically swaps the active snapshot. Private plugins are built from their source
  first; system plugins shipped with the server use their prebuilt cache without compiler workers.
- Readers see a complete old or new snapshot.
- Existing durable workflows keep their pinned versions; new resolution uses the active snapshot.
- Batch candidates pin code and configuration before writing; sealed committed chunks determine their
  runs. Later plugin changes can't add hooks to an already committed command.

### System plugins

System plugins are deployment-controlled.

- Accepted hook runs keep pinned package, configuration and script revisions through their retry
  window.
- Disablement and uninstall exclude new planning but do not cancel accepted runs.
- The kernel keeps compact revision attribution for history after executable artifacts expire.
