# Integrations

This module owns integration CRUD, webhook and browser delivery ingress, yank admission, and
integration run orchestration. Every delivery creates one run, and a delivery's `Idempotency-Key` is
that run's submission key for every source: a repeat with the same key and body answers the first run.
Only yank admission is idle-gated.

## Sync Worklist

Sync first commits yank admission, then journals a database-clock cutoff. It pages the persisted
blocked, pending, and cancelling integration runs through that cutoff in creation-time then ID order.
New yank runs and recovery runs share this worklist; unreleasable owners do not stop cursor progress.
Release retains expiry, cancellation, account, readiness, and pinned-input checks. Child
workflows retain each run's original execution ID.

Yank admission excludes disabled accounts and rechecks the account under its transaction lock.
Recovery cancels disabled accounts' outstanding runs before pinning or dispatch and uses normal
settlement to release retained inputs and pins.

Admission itself still reads the enabled yank integrations as one collection. The worklist does not
make that read bounded. Deliveries created after the cutoff wait for a later sync.

## Repeated Failures

An integration that opts in is disabled after five source failures in a row. Saving it restarts the
count: only runs created after `failuresCountedFrom` count, and only such a run can disable it, so a
run that began before the save cannot undo it.

`integrationsRecipe` derives each integration's `health` from the same runs, so the list counts
failures as this rule does. `pausedItself` tells an integration this rule disabled from one a person
paused, until it is saved again; Home lists those through `selfPausedIntegrationsRecipe`.

## Delivery Admission

The contract accepts one text payload per declared content type. Plugin sink ingress captures
`{ rawBody, contentType }` unchanged through the imports owner before acknowledging delivery.
Workflow jobs carry identifiers and execution loads the durable envelope. Provider-specific parsing,
including multipart boundaries, belongs to the integration script. The kernel Data webhook instead
requires its submission key and admits its document through the `data-json` source's admission,
which validates and stores it; its run then executes that source's kernel scripts like any
integration script.

`integrationWebhookContentTypes` declares accepted types; other types receive `415` before entering
the module. Contract clients encode through its first entry, so `application/json` remains first.
Execution receives no request headers except `content-type`; admission consumes `idempotency-key`
without forwarding it. A plugin delivery's key is claimed in the transaction that creates its run, with
a digest of its content type and body; a delivery without one is admitted as before. A repeat while
the first run is still blocked captures the envelope again if the first delivery did not, and releases
the run as the first delivery would have.

Plugin admission failures log the integration ID and, for database failures, SQLSTATE and constraint
name. Request bodies, webhook tokens, and database error messages are not logged.

A [connected browser](../browser-sources/README.md)'s observations are cut down to the provider's
declaration and captured as the same envelope, with the JSON of a `BrowserDelivery` as its body.

## Excluded Sites

`excludedSites` lists the sites a browser integration never observes. Browsers apply it before
storing anything. A browser changes one site at a time under a row lock, so two browsers never undo
each other's change; the integration screen replaces the whole list. Only browser integrations hold one.

## Limits

An integration's name, provider, and settings are capped at `INTEGRATION_LIMITS.settingsBytes`
(16 KiB of JSON) when saved or restored. Sandbox `listIntegrations` pages hold
`INTEGRATION_LIMITS.pageSize` (20) records.
