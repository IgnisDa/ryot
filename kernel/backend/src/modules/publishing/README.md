# Shared pages

A page belongs to one account and one item or collection. Its active edition and pending preparation are independent. The authenticated commands require a first-party credential. Sharing defaults to names only. The server reads a collection in rank order with the same content restrictions as a restricted client. An unregistered type is omitted from a collection. A directly selected item can still be shared by name.

Plugins use `publishingFields` to map detail and image fields from their entity projection. Both manifest decoders check the mapping. Owner fields, includes and plugin client code stay out of the visitor result. A change of active plugin revision invalidates pending approval even if the output type is unchanged.

## Preparation and approval

The capture reads membership, rows and definitions in a repeatable-read transaction. Its evidence covers subject and membership row versions, hidden records and effective installations. The service compares that evidence again after image processing and at approval. Managed assets require ownership. Remote images go through the instance egress client. A failed image is absent in both preview and publication. Rows contain independent JPEG copies and random item keys.

Preparation expires after 15 minutes. The capture rejects results beyond 10,000 rows, a 24 MiB content budget or 45 seconds. Publication takes the account write lock, checks retirement and Community capacity, and changes the active edition in one transaction. Refresh retains the link. Revocation erases the link credentials. Stop also removes the published rows and retains the settings privately. Delete removes the page and its editions.

## Visitor access

An unlisted address holds the secret in its fragment. An item address appends a dot and its page-local key to that fragment. The client clears the fragment and exchanges the secret for an hour-long grant. The database holds a digest for exchange and a separately encrypted copy for owner recovery. The encryption context binds the owner and page.

Visitor requests only read the current published rows. Each read checks the grant, link, account and hidden subjects. Reads return 24 rows and the number of the next section when more rows remain. A read
that would split a chart can include up to 48 more points from that section. Visitors search,
sort and switch layouts within each library. Each row carries its captured presentation through
refresh and restore. A continuation applies to one edition. A retained entity keeps its item link within that section. Detail requests resolve the key against the current edition. Images travel inline, so there is no public route to originals. The browser fetches remaining rows for local sorting and search. A revoked grant cannot retrieve any further results. Already delivered copies remain with their recipients.

`SERVER_DISABLE_PUBLICATIONS` disables preparation, publication, exchange and reading while allowing withdrawal. Account backup streams settings and rows in order. Restore remaps references and creates private copies with fresh page and item keys. No links, grants, public addresses or automatic updates survive restore. Review a saved copy to share it when the source is missing.

## Pro access

A composed page can mix text and independently projected sources. A partial refresh replaces one data section and keeps the other approved rows. Explicit removal invalidates pending approval and suspends automatic replacement. A document query may select entity identifiers and names, or declare one aggregate group and one measure. A record selection projects the chosen event's text and percentage independently. An ordered selection resolves positions against a second named set of identifiers and names. The owner can opt into illustrations for the referenced subjects. Artwork and additional
details must be offered by both the declared query and the same plugin's entity projection.
The server resolves these fields in batches during capture. Selection predicates stay private. The declared arguments are fixed and no document or argument is sent to the visitor.

The Applications reader projects a single entry using separate selections for fields, date and item name. It never uses agent access grants. Deleting an entry cascades to the page. Additional sections cannot reference entries. Shared photo thumbnails are re-encoded before staging.

## Refresh and diagnostics

The metrics `ryot.publishing.capture_milliseconds` and `ryot.publishing.capture_bytes` track capture cost and content size. `ryot.publishing.refresh_failures` counts failed attempts and `ryot.publishing.oldest_due_seconds` tracks scheduling delays. These series have no per-account or per-page labels.

Captures share one transaction. Each unfiltered collection can opt into automatic updates. The frequent job scans eight due pages in account order and queues one key per page. Two workers can run at once. A worker reloads the approved request, checks evidence per section and promotes each changed section independently. Failed sections retain their previous evidence for retry and successful changes keep the other approved rows. Page-level serialization prevents two sections replacing the same edition concurrently. A membership deletion clears its row reference immediately. The next capture must still match the installed plugin revisions, source evidence and edition. A pending owner preview defers automatic replacement.

For a local regression check, seed a collection with 180 books and 180 movies, with years and no images. Measure preparation, publication, then an anonymous exchange and first read together. Follow all 14 cursors, checking that the visitor gets 360 items. Investigate capture above one second or a median continuation above 50 ms on a comparable development machine.

One local macOS run with PostgreSQL and S3-compatible storage took 187 ms to prepare, 13 ms to publish and 10 ms to exchange and read the first page. Continuations took 4 ms at the median and 15 ms at the 95th percentile. PostgreSQL stored 69,120 bytes of row data for 4,570 bytes of names and years, excluding indexes and page metadata. The server's sampled resident memory rose from 1,370,144 to 1,370,224 KiB during capture and publication. Sampling every 20 ms can miss short peaks. These measurements exclude browser rendering and image processing.

Additional links each have their own digest, encryption context and optional expiry. A public address uses a separate access key that rotates when its settings change. Handle claims serialize by handle. An embed requires explicit permission. Each read checks the current grant against its own audience.

Agents can discover publishing declarations and save private drafts. Draft creation requires an approved write and cannot replace an existing page. Only the first-party owner can prepare content or change access.

Plots are declarative. The manifest compiler and ingestion validate the allowed marks and emphasis. Capture checks the requested design against the installed revision. Delivery sends only the marks and emphasis while that revision is active. The client creates an opaque, script-free document from that section's published points. It has no bridge or network permissions. A standard table remains in the host. Backups omit the optional plot binding.
