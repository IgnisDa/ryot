# Browser Extension

The WXT extension looks up the current page's media through the Media plugin's operation contracts
and posts progress to the integration webhook. The background script owns every network call; the
popup reaches it through the messages in `src/lib/messages.ts`.

## Server Compatibility

When an integration URL is saved, and each time the popup opens with one, the popup asks the
background for `GET_COMPATIBILITY`. It reads `version` and `minimumClientVersion` from the server's
`/system/config` with `readServerCompatibility` and applies `clientCompatibility` from
`@ryot-io/contract` to the extension's own release. An incompatible answer replaces the tracking
status with a notice saying whether the extension or the server needs updating; until the check
settles neither shows, and a failed check shows the usual status. Checkout, develop and unversioned builds are never blocked. Copy is English only,
like the rest of the popup.

The release is `import.meta.env.RYOT_VERSION`, defined in `wxt.config.ts` from `RYOT_VERSION`, or
else the same `git describe --tags --long --always --match 'v[0-9]*' --abbrev=12 --dirty` the server build
uses (`build-chrome` and `build-firefox`). Main CI builds release ZIPs with the tag as
`RYOT_VERSION`.
