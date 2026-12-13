# Log weight from Home

[Working order](../implementation-plan.md) · [Action design](../target-architecture.md#logging-weight)

Start after U1. Finish with a phone test on one ordinary account. Until this works, keep
the scope to one action, one preset and one Home placement. There is no application
switcher, general form designer or need to configure AI.

## W1. Prove the same write from two entry points

**Start below the UI.** Save one reading through the current full form contract and one
through a host action in a test. Compare the resulting session, metric, value, unit and
time. Use a second metric as a decoy and leave it pinned on the full form.

1. Add the smallest action declaration needed to the [manifest](../../../../packages/contract/src/modules/plugins/manifest.ts)
   and [definition validation](../../../../packages/definitions/src/definition-set.ts).
   Identify an action by owner and stable key. Declare the supported preset selection,
   input, label, option source and operation. Validate references and reject mismatched
   input or a target outside the contribution's authority. Use an unrelated fixture in
   the kernel. Keep all measurement vocabulary and payload details in Fitness.
2. Have [Fitness](../../../../plugins/fitness/manifest/plugin.ts) contribute the action.
   Use [its metric query](../../../../plugins/fitness/manifest/queries.ts) for selection.
   Project only the authorized fields the picker needs. Store the selected metric's
   typed reference. Resolve its current name and unit at use time. Never substitute the
   first metric, a matching label or the person's pinned list.
3. Have Fitness bind the single value and occurrence time to the existing
   [log input](../../../../plugins/fitness/shared/measurement-reading-operations.ts).
   Support only the typed bindings this payload needs. Build the same one-element
   `values` array and submission envelope as [the full form](../../../../plugins/fitness/client/measurements/mutations.ts).
   Keep the [operation](../../../../plugins/fitness/backend/operations/measurement-reading-log.sandbox.ts)
   authoritative. It creates the session and readings. The host never inserts a reading.
4. Resolve the action server-side against the current authorized installation. Bind the
   invocation to that installation, revision and configuration through
   [operation dispatch](../../../../kernel/backend/src/modules/plugins/operations/service.ts).
   The existing [page bridge](../../../../kernel/client/src/modules/pages/bridge/operations.ts)
   sends a content hash. That alone cannot distinguish two installations of the same build.
   Check access again before delivery. No caller-supplied operation path or new privilege.

**Prove** that a missing metric, replaced installation, stale configuration, denied
credential or invalid value cannot write. Verify the operation's existing validation and
demo restrictions still apply. Try both [Fitness operation tests](../../../../plugins/fitness/backend/operations/measurement-reading-log.test.ts)
and the [dispatch integration cases](../../../../kernel/backend/src/modules/plugins/operations/service.integration.test.ts).
If the binding starts to require a scripting language, move the translation into Fitness
and keep the same domain write.

## W2. Save one shortcut for one application

Start with the [application snapshot](../target-architecture.md#application-choices).
Give the account a default application and store an immutable revision for each committed
edit. For now the only editable section is Home. Give each placement its own identity,
an action reference and a preset. A reading, credential or pending submission never
belongs in the snapshot.

- **Read.** Derive the account from the authenticated request and resolve the selected
  application within it. Distinguish suggested defaults from a deliberately empty Home.
  A missing contribution leaves a repairable reference. A second application exists in
  tests only.
- **Edit.** Normalize the proposed replacement, expected revision, affected references
  and actor. Save the exact edit the person saw. Use the [existing receipt pattern](../../../../kernel/backend/src/modules/mutations/README.md#idempotency-keys)
  with a distinct customization identity. Recheck under lock. An authorized identical
  retry returns the original result. A different body under the same key fails. A new
  request against an old revision returns a conflict. Commit the snapshot, current pointer,
  summary and receipt together. Publish a refresh after commit and re-read on resume.
- **Undo.** Save the previous choices as a new revision under the same checks. Reset
  returns to defaults. Neither action changes a plugin, its pins or any log. Keep changes
  outside the conversation. Refuse to overwrite an intervening edit.
- **Restore.** Map application, placement, installation and metric references through
  the [archive](../../../../kernel/backend/src/modules/backups/README.md). Preserve enough
  history for the promised undo. A pristine default application must still qualify as a
  [clean restore target](../../../../kernel/backend/src/modules/backups/restore/account-cleanliness.ts).
  An intentionally edited application must be protected from replacement.

**Prove** that Personal and Gym can reference the same action with different defaults.
Edit Personal from two clients. Retry the winner and reject the stale change. Undo and
reset Personal. Restore a backup with different local IDs. Gym and the original readings
remain unchanged. A separate account cannot use either application's ID to read or edit it.

## W3. Use the shortcut on a phone

Put the first Home surface in the [authenticated shell](../../../../kernel/client/src/modules/shell/authenticated-shell.tsx).
Give it a direct entry point while existing destinations remain reachable. Reuse that
surface as the root in [A2](application.md#a2-switch-the-shell). The user can pick
**Log measurements**, select their weight metric and place **Log weight** on Home.

Open a host-rendered sheet with a focused numeric input, the resolved unit and a save
action. Preserve the full measurement dialog and its pinned selection. If the metric is
missing, offer to choose or create one in Fitness. If the unit changes during an edit,
show the new unit and ask the person to check the value. Preserve input through recoverable
failures. Return to the same scroll position when the save is confirmed.

### Interruption and retry

Extend [background submissions](../../../../kernel/client/src/modules/background-submissions/service.ts).
Today the service holds a map and a callback into a prepared page. Separate the recoverable
request from the live callback. Reuse the [submission convention](../../../../packages/plugin-client-sdk/src/queries/submission.ts).

| State | What survives | What the person can do |
| --- | --- | --- |
| Editing | A short-lived local draft scoped to instance and account when storage is available | Resume or discard. A draft can never submit itself. |
| Sent, outcome unknown | The original payload, occurrence time, target, submission ID and submitted time, saved before dispatch | Check status or retry the identical request under current authority. Never generate a fresh key automatically. |
| Rejected or expired | The entered value when safe and an explanation | Correct a definite rejection. For an uncertain expired request, inspect history before deliberately starting a new submission. |
| Confirmed | The canonical Fitness entry | Clear the local request and refresh both entry points. A second intentional save gets a new identity. |

Use host-owned storage. Keep credentials and plugin callbacks out of it. Clear sensitive
drafts on sign-out and account removal. Never replay across logins or to a replacement
installation. If storage is unavailable, keep the form open and make the limit clear.
Respect the server's [submission window](../../../../kernel/backend/src/modules/mutations/submission-window.ts).
Removing the shortcut during a save must leave its result discoverable.

### Stop and use it

Extend the [API](../../../../e2e/src/api/plugins/fitness/measurements.test.ts) and
[browser](../../../../e2e/src/browser/fitness-measurements.test.ts) cases. Pin a different
metric on the full form. Enter 72.4, lose the response after commit, reload and retry.
See exactly one session and one reading on both devices. Correct it through Fitness.
Undo the shortcut and verify the reading and original pins. Also test two deliberate
identical entries, an interrupted edit, a stale shortcut and a cold start without AI.

If ordinary capture still requires a workspace change, a plugin frame or a second
measurement implementation, resolve that before widening the action vocabulary.
