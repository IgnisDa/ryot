---
title: Telemetry
description: Choose whether to share daily usage statistics and where your server sends them.
---

Ryot asks each account before collecting usage statistics. You can decline, close the question or
use every feature without answering. To start or stop sharing on all your devices, or to
select a country, open **Settings**, then **Account**, and go to **Privacy**. This choice is
separate from Ryo and plugin permissions.

Your app sends approved activity to your own server. That server sends daily totals to the Umami
address shown when you choose. Docker uses Ryot’s Umami service at `https://umami.diptesh.me`.
Changing the address or Umami website requires a new choice.

**Even a single account can contribute.** If only one person participates, totals can reveal which
features they use. The recipient can see the server’s network address. Ryot sends no account or
installation identifiers, server names, page addresses, referrers, tracked content, health records
or conversations. It uses your selected country only, never GPS or an IP lookup.

## What counts

- Opening or returning to the signed-in app, opening a plugin, creating a backup, starting an import,
  or creating or updating an integration makes an account active. Background jobs do not count.
- Each account counts once per UTC day, once on its first active day of each UTC calendar month
  and once per platform used that day. Using both iOS and web counts as one cross-platform account.
  Separate accounts count separately. Each active self-hosted server contributes once per day and
  on its first active day of the month.
- Counts include client and server releases, Cloud or self-hosted use, platforms and optional
  country. Actions include both occurrences and participating accounts. Only bundled plugins and
  recognized import sources and integration providers can be named. Other plugins are grouped.
- Each active day starts a group. The server counts how many accounts in that group return exactly
  1, 7, 30 and 90 UTC days later, including days with no returns.

The server clears per-account counters after the daily calculation. It keeps active dates through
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
midnight at the start of the reported day. Use the `daily` property of `daily-activity` for active
accounts on one day. Sum its `monthly` property across the month for monthly accounts. Use the same
properties on `daily-installations` for self-hosted servers. For each `daily-retention-` interval,
divide summed `returning` by summed `eligible`. A zero denominator means there is no rate.

The server submits the previous UTC day once. Failed events and missed days are lost. Automatic
retries could count a submission twice. Umami visitors and page views do not measure app users.
See the [privacy policy](https://ryot.io/privacy) for Cloud and website practices.
