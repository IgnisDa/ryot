# 04 · Plugin network permissions and reserved publishers

Starts after phase 01 has merged.

## Goal

Every plugin declares the sites its scripts may call, the kernel enforces that, and the person
installing a plugin sees those sites. Adding deny-by-default after release would break every
published plugin, so it ships in v11.

## Today

- Installing a private plugin is one "I trust this publisher" checkbox
  (`apps/docs/src/content/docs/plugins/installing.mdx:20-38`). A plugin can reach any server
  (`apps/docs/src/content/docs/plugins/authoring/building-and-distributing.md:69-72`).
- Private plugins may not declare `httpRateLimits` or `oauthProviders`
  (`kernel/backend/src/modules/plugins/packages/validation.ts:81-83,121-124`).
- Origin normalization for manifests exists at `packages/contract/src/modules/plugins/manifest.ts:638-680`.
- Script HTTP goes through host calls (`kernel/backend/src/modules/scripts/host/`), then the
  platform egress client and its address policy (see `kernel/backend/README.md`, Storage And
  Transport).
- Only the `ryot` publisher is reserved (`validation.ts:32,127`); identities are `publisher/name`
  (`packages/contract/src/schema/brands.ts:92-112`).

## Work

1. **Declaration.** Add a manifest section listing the HTTP(S) origins the plugin's scripts may call.
   Every plugin declares it, system and private alike; Media lists its providers and other services,
   Fitness and the fixture plugin theirs. Reuse the existing origin normalization.
2. **Servers the user chooses.** Media integrations call servers the user enters (Jellyfin, Emby,
   Plex, Komga, Audiobookshelf, Radarr, Sonarr and similar). A fixed list cannot name them. Find how
   those plugins receive the URL today and design one mechanism that allows exactly the origins the
   user configured for that installation or integration, for example by marking which settings fields
   hold a server address. If no clean single mechanism exists, stop and report the options.
3. **Enforcement.** Refuse script HTTP calls to undeclared origins in the backend, at the single
   point every script HTTP call passes through, with an error a plugin author can act on. OAuth
   provider endpoints and rate-limit origins must be consistent with the declaration (one source of
   truth where possible).
4. **Install screen.** Show the declared sites (and that the plugin may contact servers you enter, if
   it does) in the install and update review. Follow the copy and UI guide; all locales.
5. **Reserved publishers.** Reserve `official`, `system`, `kernel`, `core`, `admin` and `ryot-io` in
   addition to `ryot`.
6. **Docs.** Manifest reference, installing guide, building-and-distributing, and the plugins
   README.

## Done when

- A script calling an undeclared origin fails; declared and user-configured origins work.
- Shipped plugins declare everything they call; their integration and provider tests pass.
- Affected package checks and tests pass, plus the plugin install, provider and integration e2e
  files.

## Decisions

_Filled in by the implementer._
