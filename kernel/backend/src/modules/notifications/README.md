# Notifications

`NotificationsService` owns channel commands and routes test and automation messages through
`NotificationAdmissions`. An automation message carries its trusted run, source key, and recipient
account. Channel tests retain a submission key and return the admitted notification ID; an HTTP
success acknowledges queueing, not provider delivery.

## Messages

An automation message is a namespace-stamped `Message`. Admission stores it in the `request` column,
never rendered text, and the input digest covers it, so deduplication does not depend on any
locale. Erasing a run's content replaces the message with the kernel `message.unavailable` key.

The delivery job renders once per notification, outside transactions, in the recipient's
`interfaceLocale`, with date arguments in their `reportingTimeZone` (zoned date-time arguments,
such as a reminder's due time, keep their own zone); an unset locale renders in the
source locale until account initialization. Only a test
notification's body renders per channel, naming that channel's service through a `select`.
`MessageRegistry.renderer` loads the kernel and plugin catalogs along the locale's fallback chain; a
message whose plugin or key no longer exists renders `message.unavailable`, and a catalog that fails
to load fails the job so it retries. Kernel templates supply the push title (`notification.title`)
and the test body. An email's subject and heading are the first line of the body, cut to 120
characters, and the lines after it are the email text; a first line that was cut is repeated there
in full. The plain-text part is the body unchanged. The HTML part uses the
`@ryot-io/email-templates` generic template, which receives rendered text plus the kernel catalog's
`lang` and `dir`. React escapes it for HTML, line breaks become `<br>`, and messages carry no markup.
User-authored text, such as a reminder message, travels as a string parameter and is never
translated.

## Admission and locking

`NotificationsRepository` is the channel writer. `NotificationDeliveryRepository` is the sole runtime
writer for notifications and channel attempts. Admission inserts the notification and, when it selected
channels, queues one `notification-delivery` [job](../../platform/jobs/README.md) in the same
transaction.

Transactions admit the account first, then the notification
source advisory lock or notification row, then the channel row and delivery row. No transaction spans rendering or external I/O.
Account retirement takes the conflicting exclusive account lock; deleting the account cascades both
ledger tables. A delivery job rechecks the account before each claim, so it cannot send for a retired account.

The source key and input digest are immutable and independent of automation-history foreign keys.
Concurrent admission returns the same notification. Different content under the same key is rejected.
Admission selects enabled channels once, leaving out those whose `disabledTypes` hold the
notification's type. A type is the owner and slug of the signal that triggered the run, or one of
`kernelNotificationSlugs` for a notification no signal announces. Only the types a person turned off are
stored, so a new type starts on. Channel tests and messages from runs of other triggers have no type
and reach every enabled channel. A new channel cannot join retained work; deletion or
disablement before a send claim skips that channel without removing its safe historical description.
An admission supports at most 200 channels. Capacity failure rolls back admission, rather than
persisting a permanent Not sent outcome.

## Send claims

The delivery job prepares a transport before claiming. A short transaction rechecks account and
channel authority and changes Queued to Sending with a new attempt ID. Only the attempt that just
acquired that claim can run the prepared transport. A retried job cannot reuse a retained claim. Result persistence retries database writes only, never the provider request.

An external attempt has a 15-second execution timeout; HTTP and SMTP socket operations also use
10-second timeouts. A retained Sending claim older than 60 seconds becomes Unknown when the job settles,
not a fresh attempt. While a younger claim remains, the job fails and retries after its backoff. Observing a younger concurrent claim does not settle it. Late results can update
only the original still-Sending attempt and cannot reopen settled work.

Accepted means provider acknowledgement, not recipient receipt or reading. Explicit rejection is
Failed. A timeout, interrupted process, lost response or unrecognized success response is Unknown.
Server disablement and unavailable channels are Skipped; no selected channels yields Not sent.
The compact outcome preserves partial success, while channel rows retain individual results.
Telegram messages are plain text, without Markdown interpretation.

Detailed diagnostic text expires 30 days after channel settlement. Source keys, digests and claims
remain retained, so a source is never replayed. The frequent cron clears expired diagnostics.

## Reads

`notification` and `notificationDelivery` are owner-only kernel-audience RyotQL tables. Plugins and
admin queries cannot read them. Recipes in `@ryot-io/ryotql-recipes/notification-delivery` expose
queue/settlement state and safe channel summaries, not credentials, source keys, account tokens,
transport diagnostics or workflow payloads.

Message arguments may reference entities with `{ entityId }`. Delivery resolves all references,
including nested messages, through the recipient's RyotQL visibility and current content language.
Only translations matching the entity's content generation apply; absent translations use the
canonical name, while missing or inaccessible entities use `message.unavailable`. Entity titles
are resolved before collecting catalog namespaces and rendering in the interface locale. Authored
reminder text remains verbatim and the scheduled instant retains its selected time zone.
