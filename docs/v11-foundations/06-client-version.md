# 06 · Client compatibility

## Goal

App-store builds of the mobile app and the browser extension release on their own schedule, while
self-hosted servers update on theirs. Each side must be able to tell the person when it is too old
for the other. Old servers will never report this, so v11 servers must report it from the start.

## Today

- The system configuration response includes the server `version`
  (`packages/contract/src/modules/system/contract.ts:37`); the client ignores it
  (`kernel/client/src/modules/server/public-settings.ts:13-19`).
- The Capacitor app bundles the kernel client; plugin iframes load the SDK runtime from the server
  (see `kernel/client/README.md`). The browser extension bundles the contract client and Media
  recipes (`apps/browser-extension/src/lib/contract-client.ts:9-37`).
- The web client is served by the server it talks to, so it always matches.

## Work

1. Add the oldest client release the server supports to the system configuration response. Decide
   how it is derived (for example the first release of the server's major) so it never needs manual
   bumps within a major.
2. The native app and the browser extension compare their own build release with it, and with the
   server's release, and show one clear screen when either side is too old: "update the app" or "this
   server needs to be updated". Follow the copy and UI guide; all locales. The web client needs no
   check.
3. Use phase 01's version comparison; do not write a second one.
4. Update `kernel/client/README.md`, the browser extension README, and
   `apps/docs/src/content/docs/concepts/mobile-apps.mdx` troubleshooting.

## Done when

- Tests cover compatible, client too old, and server too old.
- Affected package checks and tests pass, plus the server-connection e2e files.

## Decisions

- **The response field is `minimumClientVersion`, next to `version`.** Both are required in
  `SystemConfigResponse`, which documents them as reported by every release. The handler reads `ServerRelease` instead of `RYOT_VERSION` directly,
  so it is the release plugin compatibility uses and tests can override it.
- **Derivation: `<major>.0.0-0`.** `minimumClientVersion(release)` in
  `@ryot-io/contract/modules/system/version` takes the major of the server's release (`git describe`
  values read as their develop version) and returns the lowest version of that major, so every build
  of the major, prereleases and develop builds included, is supported and nothing is bumped by hand.
  Plain `<major>.0.0` would tell a `12.0.0-beta.1` app that a `12.0.0-beta.1` server is too new for it.
  A server that runs as a checkout or doesn't know its release (`unknown`) reports `0.0.0-0`, matching
  phase 01's permissive rule for such servers.
- **Client rule: `clientCompatibility(client, server)` in
  `@ryot-io/contract/modules/system/client-compatibility`,** shared by both clients and built only on
  phase 01's `parseVersion`/`formatVersion`/`compareVersions`, plus `isWorkspaceVersion` and a new
  `isDevelopVersion` that `version.ts` now exports (the develop identifier is shared with its
  precedence rule). In order: a client release that is not a version, is `0.0.0`, or carries a
  `develop` identifier is compatible (development is never blocked, and no develop client builds are
  published); below the server's minimum is `client-update-required`; a server that runs as a checkout
  or doesn't know its release is compatible; a client whose major and minor are newer than the
  server's is `server-update-required` naming the first release of the client's minor (`11.6.0` for
  an `11.6.2` app on `11.5.9`); otherwise compatible, so any patch or prerelease of the same minor
  works (`11.5.1` app on `11.5.0`). The server's minimum, not the client, decides "app too old", so a
  later server can keep supporting older clients by reporting an older minimum.
- **Server too old is decided at minor level (the user's decision).** It rests on a rule recorded in
  the contract README, the client README and the plan's SDK stability promise: patch releases never
  add an endpoint or response field that clients rely on; new client-facing API ships in minor
  releases. Comparing full versions, as phase 01's archive rule does, would make every app patch
  release block self-hosted servers one patch behind.
- **Clients decode only the compatibility pair.** `readServerCompatibility(apiBaseUrl)` GETs
  `/system/config` and decodes `ServerCompatibility` (in `client-compatibility.ts`) alone, because a
  client newer than its server would fail to decode the full response (fields added later are
  required in its schema) exactly when it must say "update the server". Its `minimumClientVersion` is
  optional, so a server that reports only `version` is still compared by its release; a 404 or a
  non-Ryot response is a failed check.
- **Build releases use the server's derivation.** Each client embeds `import.meta.env.RYOT_VERSION`:
  `RYOT_VERSION` when set, otherwise `git describe --tags --long --always --match 'v[0-9]*'
--abbrev=12 --dirty` (the extension's `build-chrome`/`build-firefox` and a Vite `define` in
  `wxt.config.ts` are new). `--always` is also added to `apps/server/tooling/version.ts`, so all three
  share one derivation and a shallow or tagless checkout yields the bare commit (unversioned, so never
  blocked, and still a non-empty `:clientBuild` segment) instead of an empty value or a failed server
  build. The stale `apps/server/tooling/README.md` description is updated. Docker builds of the
  web client already pass the image's `RYOT_VERSION`; Main CI now builds the release extension ZIPs
  with the tag as `RYOT_VERSION`, and the extension's Turbo `build` declares the variable. Native
  release builds have no CI yet; the client README says they must set `RYOT_VERSION` to the tag.
- **Native gate in the root route.** On native only, the root `beforeLoad` checks the selected server
  through `ServerService.compatibility` (no server selected: skipped) and redirects incompatible
  servers to `/update-required` with the destination, before any child guard or loader talks to that
  server. The check lives on `ServerService` rather than a new service because every route test
  runtime must match `ClientRuntime` exactly and they share `ServerStub`. Answers, compatible or not,
  are kept per server until forgotten, so only the first navigation fetches and `/update-required`
  reuses the root's answer instead of fetching again. They are forgotten on **Try again**, on
  `connect`, and when the native app resumes (`subscribeNativeResume` in `main.tsx`), so a server
  upgraded while the app was in the background is re-checked on the next navigation. A request that
  fails or takes over five seconds counts as unchecked and lets navigation continue, so a server
  behind a switched-off VPN can't hold a cold start; that failure is remembered for 30 seconds so
  later navigations don't wait again. While the check is slow, the root's `pendingComponent` shows
  "Checking server…" (the existing onboarding message) in the restoring screen's layout; it brings its
  own i18n and title providers because a root pending screen replaces the root component. `/update-required` is excluded from `sanitizeRedirect` like `/auth` and
  `/onboarding`, so it can't redirect to itself.
- **The screen reuses `AuthStatus`**, the existing pre-sign-in status screen of the same flow, with
  **Try again** and **Change server** (the existing `client.route.auth.change-server` message and
  `AuthService.changeServer`). New messages: `client.route.update-required.{app,server}-{title,detail}`
  in all seven kernel locales; the server detail names the release the app needs.
- **Browser extension:** the background answers a new `GET_COMPATIBILITY` message (decoded with the
  contract's `ClientCompatibility` schema); the popup asks when it opens with a saved integration URL
  and after saving one, and shows the notice in place of the tracking status. Its popup copy stays
  English-only and hard-coded, like all existing extension text, because the extension has no message
  catalog. The extension still tracks when incompatible; only the popup reports it. Until the check
  settles the popup shows neither the status nor the notice; a failed check shows the status.
- **Docs:** `kernel/client/README.md` (Server Compatibility), a new `apps/browser-extension/README.md`,
  `packages/contract/README.md`, and troubleshooting entries in `concepts/mobile-apps.mdx` and
  `integrations/ryot-browser-extension.mdx`.
