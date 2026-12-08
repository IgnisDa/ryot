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

_Filled in by the implementer._
