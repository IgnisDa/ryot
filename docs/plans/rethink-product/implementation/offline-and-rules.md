# Offline capture and scheduled checks

## Device behavior

Open the tracker or workout while connected. A loaded form can save locally
after the connection drops. Opening the same tracker or returning to the
workout editor retries its pending work. There is no cold-start offline shell
or background sync while the app is closed.

The tracker stores pending changes with the original submission key and time.
Photo bytes wait in IndexedDB under the server, account and draft. Where
IndexedDB is unavailable the photo queue lasts only for the current session.
Sign-out removes queued photos and entry drafts on that device. Uploads use the
original IDs, and entry writes wait for their photos. A rejected correction
shows the saved version and the draft. Keeping the draft uses a new submission
against the version just reviewed. Review and save again if the original
submission has expired.

## Local measurement

The December 13, 2026 rehearsal used one new account on a local macOS test
server with PostgreSQL. Through the authenticated API, create a tracker with
one item, a text question and a yes/no question. Write 1,000 daily entries
in order, beginning November 14, 2023. For each of the next 30 entries, time
three sequential calls with the client monotonic clock. Check the preview count
increases each time. The table gives the median and the nearest-rank 95th
percentile in milliseconds.

| Operation | Median | 95th percentile |
| --- | ---: | ---: |
| Save a visit | 18.1 | 24.7 |
| Load the first journal page | 7.6 | 16.0 |
| Preview an entry-count goal | 19.9 | 35.7 |

These are warm request times including the local HTTP round trip. They exclude
user input, rendering, file transfers and remote network latency. Other test
processes ran on the same machine. Treat the results as a baseline for this
fixture.
