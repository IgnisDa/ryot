# Applications

Personal is the default app. Its initial revision is virtual until the first
write. An additional app has its own revision history, presentation, pins,
navigation, saved page preferences and launch settings. Copying includes the
current layout and forms. Records, integrations and grants belong to the account.
Deleting an app cascades only through its revision history.

The client uses a full navigation to `/home?app=<id>` to switch apps and sends
`x-ryot-application` on authenticated requests. A missing header selects Personal.
The server checks ownership and rejects writes through missing or read-only apps.
App choices narrow the signed-in owner's working context. They confer no rights.
The unscoped `/applications` link provides recovery independently of any tracker.

A rule is a snapshot of a saved question evaluated against current records.
Its results can differ by app without rewriting events. Session timers live on
the device. Photo starts use the latest page of each selected personal tracker.

## Tracker directory

A named plugin contribution and a personal definition each supply a tracker
destination. The active selection orders the directory and scopes ordinary
search. Pinned actions use the same destination keys and application revision
as navigation. The stored pins survive a hidden destination or paused plugin.
Only active, available trackers expose their actions on Home.

The private search endpoint matches item names and displayed answers. A match
carries the tracker ID and item or entry ID. The focused page lookup checks the
account, tracker and item before returning an entry. Built-in field edits target
only the definition row for an installed tracker's declared schemas. They retain
the current follow-up and never rewrite an individual answer.

## Personal trackers

An account owns its definitions, items and entries. A destination key such as `t:journal`
only places a tracker in navigation. Hiding a page leaves its tracker active. Archiving
removes the page and stops logging. Restoring the definition reuses its existing history.

`previewTracker` binds the complete design to the account, caller, application revision
and submission time. Apply checks that proposal again under the account write lock.
The definition and its initial placement commit with the submission receipt. Item and
entry edits use the same transaction and receipt boundary. They have no plugin mutation
target. The private tables stay outside the general entity and event query sources.

Each definition fixes one item type. Multiple definitions can share it. Both parent and
definition foreign keys include the account and item type. An entry's order is occurrence
time, creation time and account-local ID. A correction keeps the last two. The previous
answer lookup uses the proposed time and excludes the entry being edited.

Only the first-party client can inspect and edit records or grant access. Design access is separate
from answer sharing. A tracker has at most one design recipient, Ryo or an API key.
The approved author retains access to the resulting design. An owner edit or undo clears
that grant. OAuth sessions have no standing design grant. A preview that would disclose
another tracker using the same items requires design access to both. Agent navigation
omits private trackers and rejects edits that would change a hidden placement.

The latest application revision stores the preceding selection, shortcuts and, for
a tracker edit, the preceding definition. Home undo checks both revisions and archives
new fields, choices or the entire new tracker so existing answers stay readable. A
backup includes the resulting tracker and its entries. It omits design grants and
the pending tracker undo, including its placement change.

Entry deletion checks ownership and revision. A repeated submission returns the original
receipt. The client keeps drafts and unconfirmed entry writes on the device until resumed,
discarded, evicted by its 20-draft limit or cleared on sign-out.

Journal answers are private. A rated list stores ordered observations and independent
favorite marks. Locations, links and photo IDs remain on the entry when the presentation
changes. Links refer to History keys owned by the account. The selected title survives
a missing target. An optional local calendar date controls grouping without changing
the instant used for ordering.

A first-party upload stages an immutable original and JPEG thumbnail under the account
and a random ID. The entry write claims all selected photos under the account lock.
Another entry cannot claim them. Removing a photo deletes its row. Deleting the entry
cascades to its photos. The next upload clears unattached files older than seven days.
Only attached images are exported. Their checksums travel in the entry record and
their bytes in archive blobs. Restore verifies both images and remaps History event
links. Private originals can contain location metadata. Downloaded copies are encoded
from pixels in the client.

The shared answers capability projects only the fields explicitly granted to
Ryo or the requesting API key. A new grant replaces the previous recipient. Correcting
an entry or merging its parent clears the grant. The grant revision protects a newer
decision against a stale editor. Revocation stops future reads. Previously disclosed
answers may remain in a model's conversation.

## History

The account timeline combines events, personal tracker entries and detached notes. Its cursor
orders by the stored occurrence instant and a unique key. Date-only and unknown values keep
their display precision. A linked item opens the owning screen for corrections. Declared
calculated rows cannot receive entry answers.

The empty target holds the current fields and optional follow-up rule for a package and type.
Individual targets hold answers and a snapshot of their meaning. Writes check the definition
revision and the target revision under the account lock. Follow-up dates are computed from live
events in the reporting calendar. No notification is scheduled. The tracker backup stream
carries both kinds of rows and restore remaps record IDs. A missing record leaves a detached
note that the owner can erase with a revision check.

Personal answers never enter the event properties. A diary grant can additionally disclose
the item name and the number of entries for that item in that tracker. The weekly evidence
capability reads only active domain records, groups sessions by their owner's start property
and exposes links back to History. It declines exact counts above 10,000 occurrences and
reports incomplete coverage for unknown dates and capped output.

## Forms and Home

The application revision stores its layout and form sets together with the previous
presentation for undo. A null list follows suggestions. An empty list is an explicit
choice. A personal tracker uses its own entry scope. A built-in form references an
installed destination and the domain occurrence type declared by its capture mapping.
The full form bypasses presentation rules while retaining field validation.

The host resolves the operation input to an account-visible item before asking
questions. Only the operation input goes to plugin code. The private answers participate
in the submission fingerprint. Inside the change transaction, the receipt writer
requires one recorded event for the expected item and scope, validates the current
questions and stores the answers against that event ID. A mismatch rolls back the
write. A retry with the same identity returns the committed result. Matching on
title or timestamp would conflate separate occurrences.

## Saved questions

The account owns a revisioned library of query definitions. Backup carries those
definitions alone. Every run resolves current field definitions, records and the
reporting calendar. The first-party route and both agent clients share the same
evaluator. Only the owner can edit the library.

Each source and recipient pair can have a standing grant. The grant names field IDs
and selected record keys, with an optional extension to entries created after the
grant. Backdating a new occurrence does not turn it into an older record. Each read
checks the grant again. SQL restricts eligible records and projects only the requested
fields. An explicit link contributes evidence only when both ends are visible.
The one-off sharing tool retains its own consent and correction behavior.

The evaluator counts eligible entries before filtering answers. Summaries, pins and
evidence come from the matching entries. A related session count uses distinct items
by session start. Grouping runs before pagination. Each response returns up to 30
groups with up to 100 evidence records per group. Truncated evidence, unavailable
fields and unknown period dates produce incomplete results. Above 10,000 eligible
entries per source the query declines to calculate a partial aggregate.

## Scheduled rules

From Questions, the account owner can schedule a one-time check of a saved
question. The rule holds a copy of the question. Its threshold counts matching
groups across all pages. A goal only records the outcome. A reminder sends the
owner's message to one enabled channel. An action also includes the result count.

Preview and activation evaluate the same question. The review fingerprint binds
the account, rule revision, draft, channel update time and preview result. A
changed result requires another preview. Pausing cancels a pending check.
Resuming requires a new preview with a future time.

The frequent worker locks the account and rechecks the schedule before reading
history. Incomplete results and changed or unavailable channels prevent dispatch.
The rule and its delivery job commit together. The delivery ledger records the
outcome. An interrupted send with an unknown outcome needs manual review.
Backups omit channel bindings. Restored rules have no scheduled check or pending
job. Marking a rule reviewed never sends a message. Follow-up dates remain
independent of notification delivery.

## Sharing a tracker

Manage apps exports one personal tracker as JSON. Names and active choices are
visible to the recipient. The author can include a fictional example and suggest
a report. No records, files, credentials, code, connections, forms or access grants
travel with a design. The dependency list must be empty. An example stays in the
preview. A report requires separate setup and approval under Questions → Rules.

An import creates an independent app, item type and tracker. A source key matches
later files to installed copies. It cannot authenticate the author, so accept
updates only from trusted sources. The server compares the incoming design with
the last imported design and the current tracker. It keeps local edits on conflicts
at the question level, including choices. Removed questions and choices are
archived so old answers still have labels. Approval covers the exact plan,
account, app revision, tracker revision and design access reviewed. Updating ends
design access. Undo restores the previous design and comparison point.

Deleting the app leaves the tracker and records available under Trackers. Export
entries downloads private JSON with photo references. A full backup includes
the photos. Download page in Questions produces a separate offline HTML file
of selected result labels and aggregates. A recipient can keep either file.
