---
title: Telemetry
description: Choose whether to share daily usage statistics and where your server sends them.
---

Ryot asks each account before collecting usage statistics. A card appears on Home after you save or
import something, or on your second day. Declining it or closing the question means no, and Ryot does
not ask again unless you agreed and the statistics later count more. Every feature works either way.
To start or stop sharing on all your devices, or to
select a country, open **Settings**, then **Account**, and go to **Privacy**. This choice is
separate from Ryo and plugin permissions.

Your app sends approved activity to your own server. That server sends daily totals to the Umami
address shown when you choose. Docker uses Ryot’s Umami service at `https://umami.diptesh.me`.
Changing the address or Umami website requires a new choice.

**Even a single account can contribute.** If only one person participates, totals can reveal which
features they use. The recipient can see the server’s network address. Ryot sends no account or
installation identifiers, server names, page addresses, referrers, titles, numbers, notes, dates,
health values, search text or conversations. It uses your selected country only, never GPS or an IP
lookup.

## What counts

- **Active accounts.** Opening or returning to the signed-in app makes an account active for that UTC
  day. Imports, integrations and connected apps do not. Each account counts once per day, once on its
  first active day of each calendar month and once per platform used that day. Using both iOS and web
  counts as one cross-platform account. Each active self-hosted server counts the same way.
- **Return visits.** Each active day starts a group. The server counts how many of its accounts are
  active exactly 1, 7, 30 and 90 days later.
- **What people track.** Each time you add, change or remove something, Ryot counts the kind of item
  and what you did, such as “movie, watched”. When you add something, it also counts where you did:
  the screen, the **Log** button, a pinned action, search, first steps, an offer after logging, Ryo or
  a connected app. Imported items only count towards how many arrived that way.
- **What comes next.** Ryot counts which action followed another on the same day. It keeps only the
  last action until then, without its time.
- **Imports and integrations.** How often they start, and whether they worked, partly worked, failed
  or were cancelled, with the general reason for a failure.
- **New accounts.** After 7 days, whether an account logged something itself, imported, connected an
  integration and came back. Accounts brought over from v10 are not new.
- **The app itself.** Screens and plugins opened, first steps finished or dismissed, offers after
  logging used or ignored, searches that found nothing, and backups.
- **The setup.** Client and server releases, Cloud or self-hosted, platforms and the optional country.

Two combinations are counted together: a kind of item with where you added it, and one action with the
next. Nothing is combined with a country, platform or release.

Every name comes from a fixed list: what the plugins bundled with Ryot declare. Anything from another
plugin is grouped as private, and unrecognized import sources and integration providers are not named.

The server clears per-account counters and last actions after the daily calculation. It keeps active dates through
the day-90 calculation. Stopping sharing clears pending counts, dates and country. Deleting the
account also removes its choice. Totals already sent cannot be separated by account.

## Server settings

To suppress the question, collection and delivery, set `DISABLE_TELEMETRY=true` on the Ryot
service and restart. This clears local choices and contributions.

To use another recipient, set both `UMAMI_HOST_URL` (the Umami address without `/api/send`) and
`UMAMI_WEBSITE_ID` (the website dedicated to application statistics). Restart Ryot. If either
value is empty, analytics are off. Private network destinations must be reachable under your
server’s outbound network policy.

## Reading the totals

In Umami, use UTC and **Events → Properties → Sum** for the `daily-` events. The timestamp is
midnight at the start of the reported day, so choose a range longer than the last 24 hours. Most
events have an `accounts` property with the number of accounts that contributed; the other properties
count occurrences.

Umami lists only the 500 most frequent pairs of event and property. To reach a rarer one, filter by
its event name first. The number of events shows how many totals were sent, not how much Ryot was used.

| Event                                                                                                                              | Properties                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `daily-activity`                                                                                                                   | `daily` and `monthly` accounts, `crossPlatform`, `cloud`, `self-hosted`. Sum `monthly` across a month.    |
| `daily-installations`                                                                                                              | `daily` and `monthly` self-hosted servers                                                                 |
| `daily-retention-1`, `-7`, `-30`, `-90`                                                                                            | Divide `returning` by `eligible`. A zero denominator means there is no rate.                              |
| `daily-newcomers`                                                                                                                  | `accounts` that finished their first 7 days, and how many `logged`, `imported`, `connected` or `returned` |
| `daily-did-<item>` and `daily-did-<item>-<event>`                                                                                  | `added`, `changed`, `removed`, and `from-<place>` for each place something was added from                 |
| `daily-did-private`                                                                                                                | The same for other plugins                                                                                |
| `daily-via-app`, `-assistant`, `-other-app`, `-import`, `-integration`                                                             | `items` saved each way                                                                                    |
| `daily-next-<action>`                                                                                                              | How often each other action came next                                                                     |
| `daily-action-import`, `daily-source-<service>`                                                                                    | `actions` started, then `worked`, `partly`, `failed`, `cancelled` or `expired`                            |
| `daily-action-integration-create`, `daily-action-integration-update`                                                               | `actions`                                                                                                 |
| `daily-action-integration-run`, `daily-provider-<service>`                                                                         | How each sync ended, as for imports. `failed-<reason>` appears only on the totals for all services.       |
| `daily-screen-<screen>`, `daily-plugin-<plugin>`                                                                                   | `actions`: how often it was opened                                                                        |
| `daily-action-first-steps-finished`, `-first-steps-dismissed`, `-follow-up-used`, `-follow-up-ignored`, `-search-empty`, `-backup` | `actions`                                                                                                 |
| `daily-platform-<platform>`, `daily-client-<release>`, `daily-server-<release>`, `daily-country-<code>`                            | `accounts`                                                                                                |

The totals cover only accounts that agreed. Someone asked on their second day has already come back,
so `returned` and short-interval retention run a little high.

The server submits the previous UTC day once. Failed events and missed days are lost. Automatic
retries could count a submission twice. Umami visitors and page views do not measure app users.
See the [privacy policy](https://ryot.io/privacy) for Cloud and website practices.
