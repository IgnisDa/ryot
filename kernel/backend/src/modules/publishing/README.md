# Shared pages

A page is a draft its owner edits and, once published, one edition that visitors read. The draft is a title, an introduction, a cover, a color and up to 15 ordered sections. Saving a draft never changes the edition. Every command needs a first-party credential.

| File            | Responsibility                                                                |
| --------------- | ----------------------------------------------------------------------------- |
| `sources.ts`    | What the owner can put on a page, and the pages Ryot suggests.                |
| `fields.ts`     | Which values each type of item offers, and the form each one is published in. |
| `resolve.ts`    | Reads the sections of a draft from the owner's library.                       |
| `edition.ts`    | Turns resolved sections into the rows and images visitors read.               |
| `images.ts`     | Encodes covers and photos into independent copies without metadata.           |
| `refresh.ts`    | Keeps published sections up to date.                                          |
| `references.ts` | Finds and remaps what a draft points at, for backups.                         |
| `repository.ts` | The only writer of the `shared_*` tables.                                     |
| `service.ts`    | Publishing, audience, links, Pro limits and visitor access.                   |
| `drafts.ts`     | Saves drafts for the owner and for agents.                                    |

## What a page can show

Definitions decide what is offered, and the kernel never branches on a plugin. A browse field with `sharing` can be shown. `about: "item"` describes the thing itself and may start included. `about: "owner"` covers everything about the person and always starts excluded. A document query with `publishing` offers a part of an item, totals or a series. `startingPoints` suggest whole pages. A list comes from a collection or a saved view, with an optional filter, sort and limit, and runs exactly as it does for the owner. Collection fields and tracker answers are offered from their own definitions.

A filter decides which items are listed and is never sent to visitors. Hidden and restricted items are left out. Only included fields reach a row, and each value is reduced to the type its column declares.

## Publishing

A preview resolves the draft and returns a digest of everything the page would reveal. Publishing resolves it again and fails when the digest differs, so an owner never publishes something they have not seen. It also fails when the draft has a newer revision.

Images are encoded before the transaction. Each call spends up to eight seconds on them and reports its progress, and the client calls again until none are missing. Encoded images are kept by source, so publishing again reuses them. A managed image must belong to the owner, and a remote one is fetched through the instance's egress client. An image that cannot be read is left out and tried again the next time. A page holds up to 10,000 rows and 64 MiB of images.

The edition is replaced in one transaction under the account write lock. Rows keep their keys across editions, so a link to one item keeps working.

## Access

A page is private, open to anyone with a link, or public at `/@name/address`. Making it private deletes its links, edition and images, and keeps the draft.

A link holds its secret in the URL fragment, which browsers do not send. The client exchanges the secret for a grant that lasts an hour. The database stores a digest for the exchange and an encrypted copy so the owner can copy the link again. The encryption context binds the owner, page and link. A public page uses a key of its own.

Every read checks the grant against the current link or public key, the account, hidden items and collection membership. Reads return 24 rows of a section, or 12 on a page with more than four sections. Images are inline, so originals have no public route.

`SERVER_DISABLE_PUBLICATIONS` stops previews, saving, publishing and reading. Owners can still withdraw and delete pages.

## Keep up to date

A section with this option stores the definitions its owner approved: each field, cover, filter and sort by hash. The frequent job queues sections that are due, taking turns between accounts, and each is refreshed on its own every five minutes. If an approved definition has changed, the section stops and the owner is asked to look. New items appear by themselves, and a member removed from a collection disappears at once. Failures back off and ask for attention after the third.

Without Pro, pages stay readable as they were published and nothing refreshes.

## Backups and agents

A backup holds drafts only. Restoring remaps their references and makes every page private, without links or an edition.

An agent can list sources and save a draft. Only the owner can publish it or change who sees it.

## Metrics

- `ryot.publishing.refresh_failures` counts failed refreshes.
- `ryot.publishing.oldest_due_seconds` is how late the oldest due section is.
- `ryot.publishing.image_bytes` is the size of encoded images.

None of them are labeled by account or page.
