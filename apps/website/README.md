# Website billing

## Independent purchases

Each customer can hold one open Cloud plan and one open self-hosted Pro purchase. Checkout uses the
customer's preferred provider. A subscription is identified by its provider and subscription ID.
Lifetime sales use the Paddle transaction ID or Polar order ID. A reviewed lifetime grant for
Cloud or self-hosted Pro has no payment details. Keep the existing Cloud user or Pro key when
recording a manually issued purchase.

The website serializes checkout, fulfillment and Pro key replacement for each customer. Reopening
checkout for the same product reuses the existing Paddle transaction or Polar session. Changing
plans updates that checkout. A payment awaiting confirmation holds the product until fulfillment.
A canceled Paddle transaction or an expired or failed Polar checkout can be replaced.

At startup the website applies migrations before accepting requests. It retries unfinished work
and refreshes linked open subscriptions at startup and every six hours. Paused, past-due and unpaid
subscriptions keep their product slot with access disabled. The next refresh can restore access if
a recovery webhook was missed. Scheduled cancellations retain access through the provider's end
date. Terminal cancellations release the slot.

When the provider lookup fails, a signed Paddle cancellation or Polar revocation can suspend
access for an already linked subscription. The provider customer and subscription must match,
and the signed update must be newer than the last recorded state. The next successful refresh
confirms cancellation or restores access. Scheduled cancellations cannot trigger this fallback.

A new webhook for the same subscription can finish an interrupted delivery using current provider
state, including revoking access while the first email is pending. Cloud password emails get a
fresh setup link on each attempt. Pending Pro keys are encrypted using a key derived from
`SERVER_ADMIN_ACCESS_TOKEN`. Resolve outstanding delivery failures before rotating that token.

## Deployment and recovery

1. Verify subscription read and cancellation permissions for both providers, Paddle transaction
   read and write permissions, and Polar checkout read and write access. Test both checkouts in
   their sandboxes.
2. Pause checkout and key replacement. Drain old website processes and stop webhook delivery to
   them before starting the new website. Keep undelivered events available for replay. Record the
   cutover time and back up the website database.
3. Check for duplicate open purchases of the same product per customer before migrating.
   Compare purchases with provider exports. Match the provider customer, product, price, billing
   interval and purchase dates. Check payment and refund status for lifetime orders.
4. Start the new website. The migration preserves existing rows and leaves references empty.
   Apply reviewed links and grants separately. Customers with unlinked open purchases keep
   access, but checkout stays on hold for those accounts. Review missing or conflicting matches.
5. Route webhooks only to the new website. Replay failed deliveries, compare both products with
   provider state, and verify Cloud access and Pro key status before reopening checkout.

If rollout fails, pause billing writes and preserve a snapshot of the current database. Keep old
website versions off the migrated database because their cancellation handlers can disable both
products. Deploy a compatible fix and compare every order and subscription changed since cutover
with the providers, including locally closed purchases. Replay the corresponding events and check
both external resources. Periodic refresh skips closed purchases.

Restore backups with the website stopped. Startup reconciliation can change access before
the first request. Check Cloud user IDs and Pro key IDs against the saved snapshot and Unkey,
including keys rotated since the backup. Correct stale IDs and disable superseded keys before
starting the website. Apply reviewed links and grants, replay payments and cancellations since
the backup, and verify actual access and outstanding checkouts before resuming traffic.

## Verification

Run `yarn turbo run typecheck lint --filter=@ryot/website` and
`yarn turbo run test:e2e --filter=@ryot/website` from the repository root. The test builds the
website and uses a disposable PostgreSQL database, a local inbox and simulated provider endpoints.
