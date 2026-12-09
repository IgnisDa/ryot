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

- **Shape: an optional top-level `httpOrigins: string[]`.** It sits beside `httpRateLimits` and is
  checked with the existing origin normalization (now also dropping a host's trailing dot, via the
  new `httpRequestOrigin` in `@ryot-io/contract/modules/plugins/http-origins`, which the rate-limit
  authority reuses instead of its own `canonicalOrigin`). Entries must be unique after
  normalization. Leaving it out means "no sites", which is what deny-by-default needs anyway, keeps
  plugins without network access free of an empty list, and leaves manifests recorded before this
  change (the golden 11.0.0 backup fixture) decoding unchanged. A plain string list can grow per-site
  fields later as an additive union, within the same-major promise.
- **One list, checked for consistency rather than merged.** Every `httpRateLimits` origin and the
  origin of every OAuth provider's `tokenUrl` (which the kernel calls for the plugin) must be in
  `httpOrigins`; the manifest schema rejects one that is not, with a message naming the limit or
  provider (both authored and built manifests, so `ryot plugin build` reports it). The list is then
  the plugin's whole outbound surface for enforcement and for the install review, with no implicit
  additions. `authorizeUrl` and `issuer` are not contacted by the server and are not required.
- **Servers people enter: a `server-url` string format.** A top-level string field with
  `format: { kind: "server-url" }` in `configSchema`, an integration provider's `settingsSchema` or an
  import source's `inputSchema` holds the address of the person's own server; values must be HTTP(S)
  URLs and the field has no default (so a plugin can't pre-fill an address the person didn't
  choose). Everywhere else (property, user settings, page settings and search-option schemas) the
  format is rejected, as are nested `server-url` fields. Today the plugins get these addresses from
  integration `providerSpecifics.baseUrl` (Jellyfin/Emby inventory, Komga, Plex, Audiobookshelf, and
  the Jellyfin, Radarr and Sonarr push automations) and import inputs `apiUrl` (Jellyfin, Plex,
  Audiobookshelf, MediaTracker); all of them are now `server-url`. Configuration is included because
  a private plugin's configuration is what its installer enters for that installation;
  `stringField` gains `format: { kind: "server-url" }` for it. User settings are excluded because
  scripts can write them through settings patches. Schema form and validation treat the format
  like `url`.
- **Which entered servers a run may call:** the origins of `server-url` values in the run's pinned
  configuration, in the admitted input or integration settings of its import or integration run
  (the same encrypted admitted state `getCurrentIntegration` reads), and in every integration the
  run's user has with the plugin's installation. The last covers automations such as the Radarr,
  Sonarr and Jellyfin push hooks, which iterate the user's integrations rather than run as one.
  Runs without a user (global crons, system subjects) get only the declared origins; kernel and
  agent scripts, which have no manifest, may call nothing (neither calls `httpCall` today).
- **Single enforcement point: `executeSandboxHttp`.** It is the only function that sends script
  HTTP, used by the plain host, inline settlement and the durable network-attempt activity, so a
  `permit` argument checked before the first hop covers all three; in durable mode the check runs
  inside the journaled network activity, keeping the workflow body deterministic. The backend
  service is `ScriptHttpOrigins` (`kernel/backend/src/modules/scripts/host/http-origins.ts`), wired
  in `boot/script-host.ts` next to the rate-limit classifier.
- **Only the URL the script chose is checked; redirects are not.** Redirect targets are picked by a
  listed server (the Cover Art Archive answers with per-request `archive.org` hosts), so checking
  them would break declared providers without stopping a listed server from forwarding data. Every
  hop still passes the address policy and rate-limit classification as before. Non-HTTP URLs are left
  to the address policy, which refuses them with `destination-denied` as before.
- **The error:** a certain failure (never retried) before any request, with the message
  "httpCall to <origin> is refused: list the origin in the plugin manifest's httpOrigins, or read the
  server from a setting whose format is server-url" and `data: { code: "origin-not-declared",
  origin }`, added to the SDK's `httpCallFailureDetailsSchema` so scripts can branch on it. A failure
  to read the plugin's sites (database, admitted state) fails the call with "httpCall could not check
  whether the plugin may call <origin>" and a warning log naming only the origin.
- **Stored per revision in `sandboxAuthority`.** `PluginNetworkAccess` (declared origins plus the
  `server-url` field keys of configuration, integration providers and import sources) is derived
  from the decoded manifest at ingestion, like the rest of the sandbox authority, and read through
  `SandboxRepository`'s existing per-revision cache, so a call to a declared origin costs no query.
  Settings are read only when the declared origins don't match. Develop databases whose revisions
  predate this change need a reset (the same reset phase 01 asked for); system plugins re-ingest
  because their manifests changed.
- **Install and update review.** Inspection returns `network: { origins, enteredServers }`; the
  wizard lists the sites as host names under "Sites it contacts", adds "Servers you enter in its
  settings" when the plugin has `server-url` fields, and shows "It doesn't contact other sites."
  otherwise. The network risk line changed from "It can contact any server on the internet." to
  "It can send your data to these sites." and appears only when there is a site or entered server.
  All seven kernel locales are updated.
- **Declarations.** Media lists its 26 API origins (TMDB, TVDB, AniList and its OAuth token host,
  Spotify API and accounts, MusicBrainz, Cover Art Archive, MyAnimeList, MangaUpdates, Hardcover,
  IGDB and Twitch auth, Giant Bomb, VNDB, Metron, TVmaze, Audible, Audnexus, Google Books, Open
  Library, iTunes, Listen Notes, Trakt, and `www.youtube.com`/`music.youtube.com` for youtubei.js);
  Fitness lists `raw.githubusercontent.com`, the fixture plugin `pokeapi.co`. Image and link URLs
  that scripts only return (TMDB images, Open Library covers, store pages) are not listed.
- **Reserved publishers** are a set in `validation.ts`: `ryot`, `ryot-io`, `official`, `system`,
  `kernel`, `core`, `admin`, refused for private plugins with the existing
  `reserved-system-identity` reason and message.
