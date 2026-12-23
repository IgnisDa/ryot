# Browser Extension

The WXT extension is a generic event source for Ryot's plugins. A plugin declares a `browser`
integration provider: which bundled observer it uses, how much of a page's address and which page
facts it gets, and which of its scripts recognizes a page. The extension observes, and everything a
page or a video means is decided on the server. It imports no plugin and runs no plugin code, so a
new plugin needs no new extension.

```
page observer → gate → interval → outbox → POST /browser/integrations/:id/deliveries → plugin workflow
```

The [Browser Sources module](../../kernel/backend/src/modules/browser-sources/README.md) serves the
other end, and the
[plugin reference](../docs/src/content/docs/plugins/reference/imports-and-ingestion.md#browser-integrations)
documents the declaration.

## Layout

| Path              | Responsibility                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------- |
| `src/engine`      | What to observe, what it becomes and when it is sent. It never touches a browser API        |
| `src/page`        | Reads a page's facts and its videos. It runs in every frame, so it imports no library       |
| `src/ui`          | The popup and the setup page                                                                |
| `src/entrypoints` | The background, which alone writes state and calls the server; the page observer; the pages |

`src/browser-layer.ts` gives the engine its browser storage, page reader and HTTP client. Tests give
it in-memory ones, and run it again over the same storage to restart it.

`build:e2e` builds the Chrome extension the [browser tests](../../e2e/README.md) install. Nobody is
there to answer the browser's permission prompt or to touch the computer, so `e2e/wxt.config.ts`
grants that build websites by its manifest and replaces `src/input.ts` with `e2e/input.ts`, which
takes the person to be present. The prompt, idle detection and Firefox are checked by hand.

## Permission

Three things have to agree before anything on a page is observed:

- An administrator activates the plugin, which lists what its integrations get.
- A person signs in on the setup page and allows an integration there. The grant records the
  observer, address detail and page facts it was given for; an integration that asks for more stops
  until it is allowed again.
- The browser grants access to websites. The extension installs without it and asks on the first
  Allow. Without a grant it registers no page observer.

`src/engine/gate.ts` applies those with the integration's excluded sites and its `blocked` state. It
runs before an observation is saved and again before it is sent, so excluding a site also drops what
waits for it. Pausing stops one browser. Private windows never load the extension.

## Observing

Both observers produce intervals with a stable `id`; a later observation of an interval replaces an
earlier one.

- **Playback.** The page observer listens for media events in every frame. It reports a video after
  it has played for five seconds, on pause and end, and every minute while it plays. An interval is
  one loaded video in one frame of one tab, and it keeps the page it started on, so navigating
  within the page doesn't move it. A page whose plugin recognizes nothing is read again with the next
  report, because sites often show the previous title for a moment.
- **Activity.** A visit is the time one page is in the focused window while the person uses the
  browser. It ends when any of that changes and is reported once. A gap of over two and a half
  minutes between reports means the computer slept, and ends it when it was last seen.

The background can stop at any time. Everything it needs is in `storage.session`, and the observers
compare what they are told with what is stored rather than counting on having seen every event.

## Outbox

Observations are saved to `storage.local`, cut down to what the integration declared, before they are
sent. A video's start and end are sent at once. Anything between waits five seconds for a newer
report to replace it, so dragging along a video makes one delivery.

Sending first recognizes the page if the integration's plugin does that, then forms a batch with a
new idempotency key. A batch may have reached the server even when its answer was lost, so it is
repeated unchanged until the server answers. A minute alarm retries. Observations expire after a
week, and pages whose plugin keeps failing to recognize them after an hour.

## Sign-In

The setup page signs in through `identity.launchWebAuthFlow` as the `ryot-browser-extension` OAuth
client, in a tab because a popup closes when the browser opens a window. Its tokens reach only
`/api/browser`. `src/identity.ts` holds the manifest key and add-on ID that browsers derive the
redirect address from, and servers accept only those addresses.

## Server Compatibility

Loading the configuration reads `version` and `minimumClientVersion` from the server's
`/system/config` with `readServerCompatibility` and applies `clientCompatibility` from
`@ryot-io/contract` to the extension's own release. An incompatible answer stops observing and
sending, and the popup says whether the extension or the server needs updating. Checkout, develop and
unversioned builds are never blocked.

The root `bun run build` command resolves `RYOT_VERSION` or the Git description before Turbo runs.
Both WXT targets use that value. Direct unversioned workspace builds use `WORKSPACE_VERSION`.
Main CI supplies the release tag when building release ZIPs.

## Interface

The pages are built from `@ryot-io/plugin-ui-sdk` components on the `@ryot-io/brand` tokens and
fonts. Their copy lives in `messages/` under the `browser-extension` namespace. `src/locale.ts`
picks the first language the browser prefers that Ryot is translated to, and falls back to English.
The pages load only the catalogs of that language: their own, the kernel's, which the UI SDK and the
shared permission texts need, and those of the person's plugins, which name the integrations.
`bun run generate` validates the catalogs, fails on unknown or unused keys in `src/`, and generates
`dist/messages/` with the `ExtensionCatalog` type behind `extensionMessage`. The description in the
browser's own list of extensions comes from `public/_locales`.
