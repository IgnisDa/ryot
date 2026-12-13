# Personal trackers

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

Only the first-party client can inspect and edit records or grant access. Agents can read
designs. The shared answers capability projects only the fields explicitly granted to
Ryo or the requesting API key. A new grant replaces the previous recipient. Correcting
an entry or merging its parent clears the grant. The grant revision protects a newer
decision against a stale editor. Revocation stops future reads. Previously disclosed
answers may remain in a model's conversation.
