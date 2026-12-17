# Website billing

## Independent purchases

Each customer can hold one open Cloud plan and one open self-hosted Pro purchase. Checkout uses the
customer's preferred provider. A subscription is identified by its provider and subscription ID.
Lifetime sales use the Paddle transaction ID or Polar order ID. A reviewed lifetime Cloud grant has
no payment details.

Before enabling checkout for existing customers, compare their purchases with provider exports.
Match the provider customer, product, price, billing interval and purchase dates. Check payment and
refund status for lifetime orders. Review missing or conflicting matches and check for duplicate
open purchases of the same product before migration. The migration preserves existing rows and
leaves references empty. Accounts with an unlinked open purchase keep their access and can contact
support. Checkout stays on hold for those accounts until their purchases are linked or marked as
reviewed grants.

The first successful migration on the health route starts a reconciliation pass, repeated every
six hours. The pass reports unlinked purchases and refreshes open subscriptions from Paddle and
Polar. Subscription webhooks use the same provider lookup. A scheduled cancellation keeps access
through the provider's end date. Check provider read and cancellation permissions before rollout.

Billing events use a per-customer database lock. Retries resume provisioning and email delivery
for the affected product. Pending email contents are encrypted with a key derived from
`SERVER_ADMIN_ACCESS_TOKEN`. Resolve outstanding delivery failures before rotating that token.

Run `yarn turbo run typecheck lint --filter=@ryot/website` and
`yarn turbo run test:e2e --filter=@ryot/website` from the repository root. The test builds the
website and uses a disposable PostgreSQL database, a local inbox and simulated provider endpoints.
