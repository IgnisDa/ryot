# Browser Extension

The WXT extension looks up the current page's media through the Media plugin's operation contracts
and posts progress to the integration webhook. The background script owns every network call; the
popup reaches it through the messages in `src/lib/messages.ts`.

The extension and Kodi send the same flat Media playback payload. The extension includes the tab
URL so the browser integration can attribute progress to the site and skip disabled sites.

## Server Compatibility

When an integration URL is saved, and each time the popup opens with one, the popup asks the
background for `GET_COMPATIBILITY`. It reads `version` and `minimumClientVersion` from the server's
`/system/config` with `readServerCompatibility` and applies `clientCompatibility` from
`@ryot-io/contract` to the extension's own release. An incompatible answer replaces the tracking
status with a notice saying whether the extension or the server needs updating; until the check
settles neither shows, and a failed check shows the usual status. Checkout, develop and unversioned builds are never blocked.

The root `bun run build` command resolves `RYOT_VERSION` or the Git description before Turbo runs.
Both WXT targets use that value. Direct unversioned workspace builds use `WORKSPACE_VERSION`.
Main CI supplies the release tag when building release ZIPs.

## Popup

The popup is built from `@ryot-io/plugin-ui-sdk` components on the `@ryot-io/brand` tokens and
fonts. Its copy lives in `messages/en.json` under the `browser-extension` namespace and renders in
English with the English kernel catalog, which the UI SDK needs. `bun run generate` validates the
catalog, fails on unknown or unused keys in `src/`, and generates `dist/messages/` with the
`ExtensionCatalog` type behind `extensionMessage`.
