# Website

Route modules connect React Router to the website’s account, billing, contact, marketing, and support features.
Paddle and Polar webhook adapters verify the request and translate it into a billing event.
The billing service owns fulfillment, renewal, and revocation. The website calls the instance
admin API through `@ryot-io/instance-contract`.

Billing events are keyed by provider and event ID. A PostgreSQL advisory lock serializes processing
per customer. The website checkpoints provisioned resources and enrollment email progress so a
provider retry can resume after a failure. Pending email data is encrypted with a key derived from
`SERVER_ADMIN_ACCESS_TOKEN` and cleared after delivery. Changing that token invalidates active website
and support admin sessions and prevents decryption of pending billing emails.

Support tickets live on the website. Customers sign in to open and answer tickets at `/support`. The
support admin unlocks `/admin` with `SERVER_ADMIN_ACCESS_TOKEN`. Each message emails only the other party,
with a link back to the ticket.

## Independent purchases

Each customer can hold one open Cloud plan and one open self-hosted Pro purchase. Checkout uses the
customer's preferred provider. A subscription is identified by its provider and subscription ID.
Lifetime sales use the Paddle transaction ID or Polar order ID. Reviewed lifetime grants for both
products have no payment details. Checkout reuses an unpaid session for the same product.

Before enabling checkout for existing customers, compare their purchases with provider exports.
Match the provider customer, product, price, billing interval and purchase dates. Check payment and
refund status for lifetime orders. Review missing or conflicting matches and check for duplicate
open purchases of the same product before migration. The website preserves the purchase references, grants and checkout sessions from main.
Finish any pending billing emails before upgrading because the encrypted notice format changes. Accounts with an unlinked open purchase keep their access and can contact
support. Checkout stays on hold for those accounts until their purchases are linked or marked as
reviewed grants.

Startup applies migrations before serving requests and starts reconciliation. Every six hours
the website retries pending events, reports unlinked purchases and refreshes subscriptions from Paddle and
Polar. Subscription webhooks use the same provider lookup. A scheduled cancellation keeps access
through the provider's end date. Check provider read and cancellation permissions before rollout.

## Tests

Run the website checks and tests from the repository root. The e2e task builds the production website
and uses the shared PostgreSQL test container. Install Playwright Chromium in the website workspace
before running browser tests. The tests use a local SMTP inbox and fake provider endpoints.

```sh
bun turbo --filter=@ryot-io/website check
bun turbo --filter=@ryot-io/website test test:e2e
bun turbo --filter=@ryot-io/e2e test:e2e -- src/api/website/cloud-purchase.test.ts
```
