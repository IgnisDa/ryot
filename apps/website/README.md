# Website

Route modules connect React Router to the website’s account, billing, contact, marketing, and support features.
Paddle and Polar webhook adapters verify the request and translate it into a billing event.
The billing service owns fulfillment, renewal, and revocation. The website calls the instance
admin API through `@ryot-io/instance-contract`.

Billing events are keyed by provider and event ID. A PostgreSQL advisory lock serializes processing
per customer. The website checkpoints provisioned resources and enrollment email progress so a
provider retry can resume after a failure. For Cloud enrollment, the website saves the request ID
before contacting the instance. The instance commits the user, sign-in identity and replay receipt
together. If a cancellation follows an interrupted enrollment, the instance disables the existing
account or records that the request ID can never create one. A signed cancellation can settle a
matching pending event during a payment provider outage once the instance confirms revocation.
Pending email data is encrypted with a key derived from
`SERVER_ADMIN_ACCESS_TOKEN` and cleared after delivery. Changing that token invalidates active website
and support admin sessions and prevents decryption of pending billing and deletion emails.

Support tickets live on the website. Customers sign in to open and answer tickets at `/support`. The
support admin unlocks `/admin` with `SERVER_ADMIN_ACCESS_TOKEN`. Customers select Cloud, self-hosted
or general when opening a ticket. The form defaults to the only product in their purchase history,
or general otherwise. Notification emails contain a ticket number and a link. Subjects and messages
stay on the website. Closed tickets disappear after 90 days. Cleanup runs at startup and hourly.
Reopening stops expiry until the next close.

## Independent purchases

Each customer can hold one open Cloud plan and one open self-hosted Pro purchase. Checkout uses the
customer's preferred provider. A subscription is identified by its provider and subscription ID.
Lifetime sales use the Paddle transaction ID or Polar order ID. Reviewed lifetime grants for both
products have no payment details. Checkout reuses an unpaid session for the same product.

Startup applies migrations before serving requests and starts reconciliation. Every six hours
the website retries pending events and refreshes subscriptions from Paddle and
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

## Account deletion

The public `/delete-account` page requires a new website sign-in. An app handoff expires after
15 minutes and must match the linked Cloud account. Confirmation expires after five minutes.
The website records the target under the customer lock, starts instance deletion to revoke access,
and cancels only that customer's open Cloud subscription. Startup and a 30-second retry loop resume
unfinished requests. For a failed or unknown operation, the website resubmits the original user ID
and saves the returned operation. If both the user and deletion record are missing, the website logs
a reconciliation error. Check the customer and operation against instance backups and restore the
missing records before retrying. Only a completed deletion permits unlinking.

Retired purchase references prevent old billing events from restoring access. Keep transaction and
provider references for accounting and applicable statutory retention requirements. Refunds follow
the existing terms. Deletion removes contact submissions and Cloud tickets. Any self-hosted purchase,
including an expired one, preserves the website login, self-hosted and general tickets, purchase
history and Pro keys. Otherwise all tickets are removed and the website identity is anonymized.
The same transaction queues the encrypted recipient for confirmation. The email worker retries
delivery for up to 24 hours. Delivery failures cannot undo deletion or prevent a new Cloud purchase.

Before rollout, verify the official instance reports Cloud deployment, test both payment providers,
and confirm the operational targets of live deletion within 24 hours and disaster recovery backup
expiry within 30 days. Confirm actual rotation and restoration procedures before publishing those
times. Restores must reapply completed deletions before serving traffic.

## Ryo reports

The production server accepts anonymous JSON at `POST /api/ryo-reports`. Configure
`TRUSTED_PROXIES` for the reverse proxy and disable request body logging there. Each process
limits an IP to five attempts per minute in memory. The website stores only the reason, optional
explanation and excerpt, a random report ID, creation time and review outcome.

Open `/admin/reports` with the support admin session. Treat excerpts as untrusted. Reproduce
harmful cases with synthetic data, improve the prompt or tool safeguards and add a regression test
before marking the report addressed. Dismiss spam or invalid cases. Never copy submitted text into
logs, issues or fixtures. The queue hides expired reports immediately. At startup and hourly,
one database statement replaces reports aged 90 days or more with totals by reason and outcome.
