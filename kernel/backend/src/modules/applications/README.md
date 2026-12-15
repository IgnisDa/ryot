# Applications

Personal is the default app. Its initial revision is virtual until the first
write. An additional app has its own revision history, presentation, pins,
navigation, saved page preferences and launch settings. Copying includes the
current navigation, pins and forms. Records, integrations and grants belong to the account.
Deleting an app cascades only through its revision history.

The client uses a full navigation to `/home?app=<id>` to switch apps and sends
`x-ryot-application` on authenticated requests. A missing header selects Personal.
The server checks ownership and rejects writes through missing or read-only apps.
App choices narrow the signed-in owner's working context. They confer no rights.
The unscoped `/applications` link provides recovery independently of any tracker.

Session timers live on the device. Photo starts use the latest page of each selected
personal tracker.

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

Each application revision records one setup change, its author and the resulting
selection, shortcuts, pins and forms. The previous revision is the state before the
change. A tracker change also records the preceding definition, and a question
addition records the new field IDs. A change can be undone only while it is the
newest revision of its app and, for a tracker, while the design revision is unchanged.
The owner can undo any change; an agent only its own. Undo is a new revision that
cannot itself be undone. It archives new fields, choices or the entire new tracker so
existing answers stay readable. A backup includes only the current state, the
resulting tracker and its entries. It omits design grants and the change history.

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

The application revision stores form sets. A personal tracker uses its own entry scope. A built-in form references an
installed destination and the domain occurrence type declared by its capture mapping.
The full form bypasses presentation rules while retaining field validation.

The host resolves the operation input to an account-visible item before asking
questions. Only the operation input goes to plugin code. The private answers participate
in the submission fingerprint. Inside the change transaction, the receipt writer
requires one recorded event for the expected item and scope, validates the current
questions and stores the answers against that event ID. A mismatch rolls back the
write. A retry with the same identity returns the committed result. Matching on
title or timestamp would conflate separate occurrences.

## Sharing a tracker

Manage apps exports one personal tracker as JSON. Names and active choices are
visible to the recipient. The author can include a fictional example. No records,
files, credentials, code, connections, forms or access grants travel with a design.
The dependency list must be empty. An example stays in the preview.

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
the photos. A recipient can keep either file.
