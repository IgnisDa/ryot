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

## Migrations

The Drizzle migrator applies only migrations stamped later than the last one the database
recorded; it skips older ones without an error. When a merge brings in migrations from another
branch, delete this branch's unreleased migrations and regenerate them after the incoming ones so
they get newer numbers and timestamps. A test fails when journal timestamps are out of order.

## Tests

Run the website checks and tests from the repository root. The e2e task builds the production website
and uses the shared PostgreSQL test container. Install Playwright Chromium in the website workspace
before running browser tests. The tests use a local SMTP inbox and fake provider endpoints.

```sh
bun turbo --filter=@ryot-io/website check
bun turbo --filter=@ryot-io/website test test:e2e
bun turbo --filter=@ryot-io/e2e test:e2e -- src/api/website/cloud-purchase.test.ts
```
