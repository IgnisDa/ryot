# Kernel Client

The kernel is one React DOM application: browsers run it directly, while iOS and Android run the
same build in Capacitor WebViews.

## Ownership And Isolation

The kernel owns authentication, server selection, the single global URL and history, artifact grants,
bridge dispatch, and all native and platform authority. Plugins own domain UI and behavior.
The shell selects a client page document from the committed route's loader data. Compatible pages
share a compiled React DOM artifact in a sandboxed, opaque-origin iframe. Shared host screens live
in the shell. Opening provider search from a saved view also opens the view's URL-owned add screen.

`modules/plugins` owns installation management and the executable catalog. The catalog joins the
[client catalog](../backend/src/modules/plugins/README.md#client-catalog) rows with each revision's
client data, which `PluginCatalogService` fetches once per login, plugin, and content hash, sharing
in-flight fetches, and keeps for the session; the response is immutable for the client's build, so
reloads reuse the browser or WebView HTTP cache. A plugin whose client data fails to load lists
without entity routes, presentations, or assistant starters until the next catalog load. Mutations
do not refresh the catalog; its event stream does, and the shared event-stream reader reconnects
after about two missed server heartbeats. The provider closes the stream while the document is
hidden, so background tabs leave the browser's few HTTP/1.1 connections free. `catalog-invalidated`
refetches it, and `connected` refetches only when its version differs from the loaded catalog's.
Each refetch advances the invalidation revision that ingestion consumers and page freshness checks
follow.

`modules/pages` owns how a prepared page executes: `preparation` resolves targets and freshness,
`documents` selects route data and constructs `srcdoc`, `runtime` holds the document host that
retains composition runtimes and the iframe host that runs one frame, and `bridge` owns the port
session and its capability producers.

The iframe receives no bearer credentials and has no direct Capacitor access. Its only privileged
connection is the `MessagePort` offered by the frame. The shared host checks the iframe window and
opaque origin, then matches the one-time nonce and embedded composition identity on the port before
sending init. After ready, plugin requests cross the port as narrow, schema-checked capabilities. The kernel
applies authentication, installation scope, and platform policy. A plugin upload sends only bytes with
a proposed file name and content type; the kernel keeps intent creation, transfer, and completion.

Bridge requests run in fibers interrupted on document replacement/session close. RyotQL and asset
cancel messages interrupt their matching work. Capability producers classify expected failures; the
bridge validates/encodes replies, substitutes safe failures for malformed results, reports defects
internally, and suppresses interrupted or stale replies. SDK operations and cancellation contracts
are documented in the [client SDK](../../packages/plugin-client-sdk/README.md#capabilities).

The kernel backs plugin device storage through `ClientStorage` because opaque-origin frames have no
`localStorage`. Values are isolated by server/user/plugin/key, and `AuthService` clears the
server/user's values on sign-out and server change. Each write recounts the plugin's stored keys and
values against `DEVICE_STORAGE_PLUGIN_MAX_BYTES`, so there is no separate usage record to drift.
Contributor checks bound the frame, not mutually trusting modules within its realm; see the
[SDK device storage contract](../../packages/plugin-client-sdk/README.md#capabilities).

Client artifacts are immutable, content-addressed outputs of a compile-only contributor graph.
Shipped client-page builds are materialized during server boot, including when the database has no
users. Plugin and renderer mutations materialize affected builds; user bootstrap checks that its
required builds already exist without invoking the compiler. Navigation preparation only resolves
the current page and finds its global build. A new frame fetches its document once from the
authenticated document endpoint and renders it into `srcdoc` with `sandbox="allow-scripts"`, so the
frame keeps an opaque origin and never has a capability URL as its document URL. The document's
`<base>` is the selected server origin, followed by a `no-referrer` policy, because a `srcdoc`
document otherwise inherits the host's base URL and referrer policy, then a Content-Security-Policy
and DNS prefetching off: scripts, styles, fonts and fetches load only from `/api/page-bundles/` on
that origin, images and media from anywhere, and nothing else, so plugin code reaches data and other
sites only through the bridge. Its private artifact URLs carry
expiring grants; immutable cached files keep working after expiry, and a failed bootstrap offers a
retry that reprepares into a new frame. A separate freshness check on catalog invalidation detects
changed page or plugin state and offers an explicit reload. There is no plugin-owned artifact
selection or grant route.

The kernel resolves every committed URL explicitly. Kernel routes render kernel surfaces;
`/p/<publisher>/<name>/*`, `/v/p/<publisher>/<name>/<slug>`, `/v/k/<slug>`, and
`/e/:entityId` resolve to client-page targets for plugin routes,
saved views, and persisted entity provenance. A plugin overview resolves to its manifest home view
target while retaining the plugin URL. The shell retains up to three iframe runtimes keyed by
artifact hash. A different page using the same artifact replaces the document context and remounts
the page React tree while retaining the iframe, bridge, and SDK runtime. Plugin routes that select
the same page keep its document: the plugin resolves path, search, and route parameters from the
live location, so only the location updates. Retained frames keep entity
interests warm, but only the active frame owns shell integrations. Removing a page from navigation preserves direct access to authorized routes.
Pausing an installation disables its execution independently of navigation.

There is one global history. Plugins request tagged route or entity navigation, and the kernel writes
the canonical URL. The kernel sends each accepted location with its history `index` and stable entry
`key`; replacements, including page-state replacements, retain that key, while pushes create a new
one, so a replaced route updates the current frame resources in place. Plugin screen stacks use
those values, never pathname inference, to distinguish push, pop, and replace, and mount a new screen
when a replaced route resolves different content.

Saved-view search, filters, sort, and layout changes update the active document's location without
preparing a new page. Leaving the route discards its loader cache, so returning reads the current
view and device layout. Explicit invalidation still reloads the prepared page.

Analytics uses this same saved-view location path. The route validates only its own search keys;
renderer-owned parameters such as the analytics selection pass through in-place updates and history
restoration unchanged.

Document-declared page shortcuts register in the kernel realm alongside iframe registrations and
are removed when the bridge closes. The desktop sidebar and mobile drawer share the authenticated
loader's navigation data; consumers do not mutate that snapshot.

Protocol schemas and bridge identity live in
[`@ryot-io/plugin-client-contract`](../../packages/plugin-client-contract/README.md). SDK runtime
behavior lives in [`@ryot-io/plugin-client-sdk`](../../packages/plugin-client-sdk/README.md), and shared screen and
interaction rules live in
[`@ryot-io/plugin-ui-sdk`](../../packages/plugin-ui-sdk/README.md).

## Application Services

`AuthenticatedApi` runs authenticated contract programs, and `AdminApi` runs contract programs
with an administration token. Feature services can bind a generated HTTP group with
`bindAuthenticatedGroup` and pass the generated endpoint request at the call site. Kernel queries
and mutations use `runHostGroup` to select an endpoint with the active login scope. Upload byte
transfers and ticket-based downloads use transport helpers in `api`. Visitor requests resolve the
browser origin and use the unauthenticated public client.

Authenticated kernel settings and account screens load and change data through the same shared query
and mutation layer as client pages. Route loaders retain access decisions, redirects, and not-found
checks. Pre-authentication routes have no authenticated API scope. Server administration calls use
the administration token.

`boot/layers.ts` merges feature-owned layers for authentication, server selection, navigation,
plugin requests, entity interest, client pages, assets, and other features. `api/layer.ts` builds the
shared contract transport and API services. Every `ClientLive` layer must be
synchronously constructible because `main.tsx` creates the runtime with `runSync`. Asynchronous
setup belongs inside service operations.

File downloads share `modules/downloads/file.ts`. Web clients open a download link for a ticket URL
or a generated Blob. Native clients download directly to a temporary cache file and open the
system share sheet. The temporary directory is removed after completion or failure. Backup archives,
import issues and server logs use download tickets obtained through `AuthenticatedApi` or `AdminApi`.
Links and text that users pass on go through `modules/device/share.ts`, which
opens the system share sheet on native clients and copies to the clipboard on the web.
`useShareAction` binds it to the UI SDK `CopyField`; token-scoped Server administration screens, which run
outside the Ryot provider, build it with `shareActionWith` and their route runtime.

Authenticated loaders and the shell share a login-scoped SDK runtime. Preloading can construct the
client, and mounting the authenticated layout starts its entity watch and derived-data subscription.
Token refresh preserves the login. Replacement closes the SDK runtime and its subscriptions and
unmounts the shell's retained frames. Authenticated requests bound to a login reject credentials
from a newer login. Plugin documents have one subscription outside the request table, released by
the common iframe finish path. See the [entity interest protocol](src/modules/entity-watches/README.md).

## Background Submissions

`modules/background-submissions` owns shell-run plugin writes. `BackgroundSubmissionService.open`
creates the tray for the active login. Disposing that login empties the tray and interrupts in-flight
attempts, including when the same user signs in again. Inputs and labels live only in memory. A label is
a local message from the plugin's catalog; the tray stamps it with the target plugin's namespace
and keeps it, and the plugin's catalog name, as messages rendered at display time. The
server-side outcome of an interrupted attempt stands, but the tray does not claim it.

A `background-operation-request` is accepted only from the active, non-inert frame with no pending
update, and only for a package that is both a `plugin` contributor of that frame's identity and one
of its operation targets with the same installation. The tray also requires the installation in
the catalog, whose name attributes the entry. Acceptance goes through the bridge request table, so
interrupted or stale replies are suppressed; the reply is posted before the attempt starts, and a
suppressed reply cancels the reservation. `BACKGROUND_SUBMISSION_LIMITS` caps in-flight attempts
per tray and per bridge session and the tray's entries; when full nothing starts. Pending entries are
never evicted: the oldest success goes first, and with only failures left the request is refused.

Each attempt runs `PluginOperationsService.invoke` outside the bridge session with the target's
content hash captured at acceptance. A stale revision becomes `app-updated`, which is final and
offers Reload; its copy says the write may have been saved if an earlier attempt ended in
`transport`. Retry is offered for `transport` and `malformed-result` entries while the captured
installation is still in the catalog, and resends the identical input, idempotency key, and content
hash. `operation-failed`, `changes-conflict` (with its conflict
code, shown as changed elsewhere), and `operation-rejected` (with its message) are final. Successful
results run `mutationCompleted.refresh`, refreshing pages, and auto-dismiss after six seconds, or
twelve with follow-ups; failures stay until dismissed. `background-operation-settled` reaches the
accepting document only while its bridge session is active and the document has not been replaced.

A successful result may carry `followUps` (`OperationFollowUps` in `@ryot-io/contract`): what a person
can still do about the activity just saved. The tray keeps the entry open while a person hovers,
focuses it or picks a date, and offers Undo, Change date, a star rating and one plugin-worded action. Choosing one
invokes the operation `followUps` names, in the same entry and under a new idempotency key, with its opaque
`context`, the action and the ID of every event the entry has created so far; a result with a
`followUpContext` replaces that context for the next action. The tray knows nothing else
about the activity; a result whose `followUps` does not decode offers none.

The shell renders the tray through the UI SDK `ActivityTray`: a bottom-right stack on desktop and a
bottom sheet above the phone tab bar and safe area on compact screens. Labels are text nodes; status words, Retry,
Reload, Dismiss, and the attribution format are kernel-owned. One polite live region announces changes,
throttled to one announcement per two seconds with bursts coalesced.

## Interface Language

`modules/i18n` owns the shell's locale. Before the authenticated preference loads, the shell uses
the last account locale remembered in `ClientStorage` or the device locale. The full tag formats
dates and numbers, while the selected kernel catalog supplies the document's `lang` and `dir`.
Inside the authenticated layout, `AuthenticatedMessages` applies and remembers the saved locale.
If an account has no locale, its first standard, non-impersonated session attempts to initialize
it from the device. English is the account default until initialization succeeds. The store loads
the listed plugins' catalogs for the locale's fallback chain, retries failed loads on a bounded
schedule, and reloads them when ingestion changes the catalog. First paint waits until the
preference and catalog loads settle. Afterwards,
while plugin catalogs load or retry, missing plugin messages render the neutral `message.loading`
text, and plugin documents receive the namespaces still loading as `pendingNamespaces`. A
document's published screen title is display text that the shell renders, accepting messages only
from namespaces the document receives catalogs for.

Every error the shell shows goes through `formatError(t, error, fallback)` from
`@ryot-io/plugin-client-sdk/react`: a contract error's `reason` message, found through wrapping
`cause`s, or an operation's rejection message, else the caller's fallback. Host mutations therefore
keep the API error instead of mapping it to a bare `RyotClientError`. The language picker labels
each interface locale in its own language and hints its name in the current one. **Use device
locale** copies the current device locale into the account preference when saved. The `en-XA`
pseudo-locale appears in the picker only when it is the saved value.

Interface and content language are independent. Content language overrides are canonical BCP 47
tags, including regions and scripts. With no override, content keeps each provider's canonical
language, regardless of the interface locale. Translation overlays and jobs retain the explicit
content language tag. The content picker offers common languages and regional variants and
accepts other tags through its custom field. Its choices are independent of the available UI
translations. Providers decide which
translations are available and own conversion to their API's language representation.

## Navigation And Screens

`resolveEdge` separates visible leading intent (`back`, `drawer`, or `none`) from interactive edge
ownership. The kernel grants a plugin the back edge only after the active document reports a previous
screen for the current history `index` and `key`. The plugin executes a granted gesture and posts
`navigate-back`; the kernel performs the pop. Per-frame gesture data never crosses the bridge.

The kernel also sends `compact` and safe-area insets. An iframe measures its content area, not the
outer viewport, and `env(safe-area-inset-*)` is zero there. Plugins must use these kernel values for
layout and custom chrome. Kernel surfaces can use CSS `env()` directly.

Kernel `AppScreen` and plugin `PluginScreenFrame` share the
[UI SDK frame](../../packages/plugin-ui-sdk/README.md#screen-frame). The kernel accepts title/readiness
messages only from the active installation and current history entry.

`historyEntry` is the only code that may read TanStack Router's `__TSR_*` state. Every navigation path
must supply an `index` and `key`.

### Scroll And Focus

`MainViewProvider` in the root route owns navigation scroll and focus on every route, including the
stand-alone sign-in, onboarding and OAuth pages. Its scrollers are the document and every scroller
inside `#main-content`, and it focuses `#main-content`. The router refuses TanStack scroll
restoration for every location, which also turns off TanStack's reset to the top, and the provider
sets `history.scrollRestoration` to `manual`. When the router's resolved location changes, it
classifies the view through the UI SDK view history, by history entry key and view identity. The
identity is the leaf route match and its path parameters. While a plugin surface shows, the
client-page document host claims it as the displayed frame and document, so navigations within one
document belong to the [client
SDK](../../packages/plugin-client-sdk/README.md#client-pages-and-routing) and a different document
is new content. A claim that settles after its navigation, such as once the shell finishes loading,
renames the displayed view without acting. Positions are captured before each load.

- New content resets every view scroller that was scrolled before the navigation, and focuses the
  main view. The first load moves no focus.
- Returning to a history entry restores the positions its scrollers had when it was left, as their
  content grows, and focuses the main view when the identity changed.
- The same identity with a changed location, such as search or a pushed filter, keeps scroll and
  focus.

Scrollers outside the main view, such as the sidebars, keep their own positions. Routes do not reset
scroll or move focus on navigation themselves.

The bridge reports a 422 `PluginOperationRejected` as `operation-rejected` with the operation's
message and a 409 `changes-conflict` as `changes-conflict`; other declared platform failures are
`operation-failed` and unrelated causes are `transport`. A successful response reaches the plugin as
its `value` plus the kernel's `committed` identifiers.
Provider search names its failure: a `search-failed` refusal with cause `missing-config` shows which
configuration field is missing, `provider-error` says the provider could not complete the search, and
only real transport failures show the connection message.

Saved-view renderers own their title and icon inside the iframe. Entity-browser layout selection is
stored locally, with explicit URL state taking precedence. The shell handles entity picking,
collection editing and membership, collection reviews, reminders, reporting, and sharing for
plugin, entity, and saved-view documents. The bridge validates each tagged request and its variant's
result. It allows one pending screen per frame. The initiating frame becomes inert while its screen
is open, and departing the document cancels the request. Saved-view provider search follows its
own history entry until that entry closes.
The collection membership screen stays open after adds, detail edits, and removals, returning to its
searchable collection list. Closing it reports the last membership change, or cancellation if none
was made. Collection-specific requests open that membership first; Back returns to the list, and
removing the item from that collection closes the screen.
The bulk collection-member screen shares that collection list and membership-field form. Adds pick
a collection, collect its membership fields once for every item, and add only absent members;
removals confirm first. Both write each membership through the ordinary collection commands with
bounded concurrency, show progress, keep failures for retry, and report `changed` when any write
succeeded, including after closing mid-run, which interrupts the remaining writes.
Saved views accept library picks for their single subject using the library declared on its entity schema. That
modal remains open after import and refreshes the page when it closes. Library picks create through
the catalog `createRoute` when one exists; otherwise, and always for plain picks, creation uses the
inline form for a server-declared `editor` saved through the kernel editor endpoint, else none.

### Command Center And Sidebar

The command center (`modules/command-center`, opened by Mod+K, the sidebar Search row, or the
forwarded iframe shortcut) is a combobox dialog over the shell's overlay arbitration; Escape and
Back close it through the shell back interceptor. Before anything is typed it lists the last
destinations opened from it, stored per server/user scope on a best-effort basis, what the person
logged last, and the trackers to log in; a new account sees its pages instead. While searching:

- **Top results** ranks the hits of every view searched: the pages in the sidebar, or every view
  that declares a `librarySearch` query once Everywhere is chosen. The views come from
  `librarySearchViewsRecipe`. When nothing matches, their `librarySimilar` queries look for names
  spelled much like the text.
- **Trackers** lists matching items and entries of personal trackers.
- **Pages** matches destinations, collections and settings by name.
- **Actions** opens Add to library with the current query, and widens the search to Everywhere. The
  destination list comes from `libraryDestinationsRecipe`, grouped by plugin. Only an explicit
  single-type filter or a single available destination skips the chooser. Source options stay with
  their source for the session.
- **Ask** asks the assistant the typed text. It never takes the default selection, so Enter still
  opens the top result.

Searches are debounced and a new one interrupts the last. Rows never belong to an older text than the
one typed: results show together once all have answered or a short budget has passed, and later
answers join them. A failed source is named above the rest.

Home, the sidebar, the drawer and the phone bar consume the account arrangement. Navigation is the
active destinations in order, with no grouping; the client never interprets destination keys. The
first two destinations have phone bar shortcuts, and unavailable destinations are skipped. Home is
native kernel UI: plugin home sections render in one auto-sized page frame, and the note, pinned
trackers, shortcuts, the last 7 days and recent moments stay outside it because every contributor
in a page document shares one JavaScript realm. The Personal app reads its journal for those
moments. The root URL redirects to Home.

Home lists the first steps plugins declare in `client.gettingStarted`, then importing history, until
all are done or the account dismisses them (`user.gettingStartedDismissed`). Whether a step is done
is read from the account's records, never stored. An account that took the server's time zone during
an upgrade (`user.timeZoneAssumed`) is asked once whether to use the device's; saving a time zone
settles it. An upgraded account starts with the steps dismissed.

## Overlays And Back

Overlay dismissal follows ownership:

- Every overlay registers a back interceptor: dialogs, sheets, drawers, menus and selects.
  Android hardware Back, the overlay edge-swipe and the browser's Back close the topmost one before
  history is popped, including at a destination root. `BackClosesOverlays` is the root route's
  blocker for the browser's Back.
- A browser reports Back only between steps of one document, so `createVisitHistory` keeps a copy
  of a visit's first page one step below it. Reaching the copy closes the topmost overlay and returns
  to the page, or carries on out of the app. The copy is added when something opens on the first page
  or the page is left for another, so it never discards steps ahead. It carries the router's own
  state unread, under the `ryotVisitStep` mark; the router sees neither the copy nor the mark, so
  `canGoBack`, entry keys, scroll and focus ignore it.
- URL-state overlays push a history entry and close by popping it, with replace only for direct
  entry. Closing one from the browser's Back lets that same step through.
- The app's own steps back go through `useStepBack`, which closes nothing on the way.

The UI SDK owns document-local focus, Escape, outside dismissal and shortcut scope. The kernel
selects which document receives semantic Back, giving open shell overlays priority over the active
iframe. The frame reports how many overlays are open and how many of them cover the screen; only
covering ones change the shell's chrome, so a menu leaves it alone. A dismissal acknowledgment
completes the request, and subsequent overlay state comes from the frame's registration lifecycle.

Every route has one `<main>`, one `<h1>`, and one `usePageTitle` owner, including pending, error,
not-found, and plugin-ready branches. The root owns the skip link and route announcer.

## Plugin permissions

Before loading a document, the shell checks that the account allows every plugin installation
sharing its JavaScript environment. Each contributor can see the page context, account preferences,
query results, files and other contributors’ data in that environment. The answer is stored on the
installation (`dataAllowed` in the plugin catalog), so it covers every page the plugin appears on
and every device the person signs in on; uninstalling the plugin clears it. An answer names the
activation it was given to, so one that arrives after a reinstall changes nothing. A page with a
plugin that has no answer asks for that plugin.

Home opens the question by itself once, while the account allows no plugin yet. After **Not now** it
keeps one row that opens the review; other pages show the question in place. Draft consent is bound
to the preview code and never stored.

Each plugin's page under **Settings → Plugin preferences** changes its data access and its answered
device requests. Turning off data access unloads affected frames and keeps the other plugins'
access.

Device requests require a current, active, single-plugin page, a declaration in the installed
revision and a separate local decision for the server, account and installation. Home, Analytics and
previews cannot request device access. A kernel saved view such as Analytics can only offer a PNG of
itself: the host shows the picture and saves it once the person chooses to. The platform and OS may
still decline. Live Activities exist only on iOS.

## Native Builds

`modules/device` owns scheduled alerts, screen-awake demand, foreground haptics, and scoped return
shortcuts. The root registers native listeners once; the authenticated shell supplies the current
server/user scope. Scope changes cancel departing alerts. Notification taps wait for matching
authentication and navigate through semantic page targets. Frame disposal releases awake demand but
does not cancel intentional alerts. Local metadata contains only scope, installation, key/native-ID
mapping, and shortcut targets; plugins own their draft data and deadline reconciliation.

iOS suppresses notification presentation while foregrounded; plugins own foreground feedback.
Returning to the app clears delivered local alerts without cancelling pending alerts or their tap
targets.

### iOS Live Activities

The kernel registers the native capability with its custom bridge view controller and renders
ActivityKit cards in the Live Activities widget extension. The iOS 16.2 feature does not change the
app's iOS 16 minimum; Android and web are unsupported. Debug and release widget-extension identifiers
are `io.ryot.app.dev.liveactivities` and `io.ryot.app.liveactivities`.

The kernel derives an opaque native owner from server, user, and installation scope; native IDs never
reach plugins. There is at most one active card per installation and four across the app, subject to
OS limits. Cards survive iframe eviction. Scope changes, logout, and plugin catalog removal end
cards; hiding a plugin does not. The native registry recovers ActivityKit activities and retains
ended or dismissed keys in a bounded 128-record registry; terminal records older than eight hours
are pruned when a new activity starts.

The system renders timer values from dates without per-second JavaScript or native updates. A stale
date does not act as an exact alarm or continue timer progression; notifications use the separate
scheduled-alert capability. The compact Dynamic Island shows the secondary value when supplied,
otherwise the primary value. This keeps the overall elapsed timer visible during a countdown without
depending on a stale-state refresh to switch back. Expanded and Lock Screen presentations retain the
primary countdown and secondary value. The feature uses no third-party package, app group, or push service. The
native recovery policy is pure Swift, and the App compiles the same policy source. Run its tests with
`swift test --package-path kernel/client/ios/LiveActivityPolicy` from the repository root. Acceptance
also requires a physical iOS device with the debugger detached.

Android scheduling first creates an inexact alert, then upgrades through the non-prompting update
API when exact-alarm access is available. This avoids an automatic Settings redirect if permission
changes during scheduling. An alert left inexact for want of that access reports `canAllowExact`,
and `allow-exact-alerts` opens the system setting, outside the device service's lock so other
requests carry on; the plugin then schedules its running alerts again. The app keeps
`SCHEDULE_EXACT_ALARM`, which the person grants, instead of `USE_EXACT_ALARM`, which Google Play
limits to alarm and calendar apps. Notifications use the white `ic_stat_ryot` mark. Revocation and
Doze can still delay or remove alerts. Audible alerts use the system sound. Web alerts require
notification permission and a running host; closed-browser delivery is unsupported. A tap on a web
alert goes back to the window that showed it, or opens the alert's target when no window is left. No
alert availability result replaces a plugin's persisted deadline.

Tracker location fields read the WebView's Geolocation API only when the person chooses "Use my
location". iOS declares when-in-use access and Android declares coarse and fine location, which
Capacitor's WebView requests at that moment; the app never requests background location.

Capacitor has no variant system, so platform build configuration owns app identity.
`capacitor.config.ts` always records production identity and must not branch on environment.
It sets no `backgroundColor`: until the page paints, `RyotBridgeViewController` on iOS and the
`window_background` colour resource on Android follow the phone's light or dark setting.

`ThemeController` sets the system bar icon style from the theme in use. Android WebViews before 140
cannot draw behind the system bars, so Capacitor pads the window there; the `WindowColors` native
plugin colours it with the page colour at the top and, while the phone tab bar is shown, the tab
bar's colour at the bottom.

|            | Debug             | Release       |
| ---------- | ----------------- | ------------- |
| Name       | Ryot Debug        | Ryot          |
| Identifier | `io.ryot.app.dev` | `io.ryot.app` |
| Icon       | Blue `#4dabf7`    | Orange        |

iOS reads the name, bundle identifier, and icon set from per-configuration Xcode settings. Android
uses `applicationIdSuffix ".dev"` and debug resource overlays. Both variants install side by side;
`bun run ios` and `bun run android` build Debug.

Both platforms register only their variant's identifier as the deep-link scheme.
`resolveDeepLinkHref` folds a custom scheme's authority into its path and accepts HTTP(S) paths;
other schemes are ignored. Native launch URLs replace the current entry. Android hardware Back pops
the global router history and exits only when no entry remains.

Android 17 and later block connections to the local network until the person allows them. Onboarding
asks only when a self-hosted address resolves to a private address: `LocalNetwork` explains the
request first, then the native `LocalNetworkPlugin` shows the system prompt.

On iOS, the bridge controller sizes the WebView with UIKit's keyboard layout guide. The shell and
its iframes receive the same reduced layout height when the docked keyboard opens. In a browser the
keyboard covers the page instead, so `useKeyboardInset` publishes its height and the shell, expanded
frames and modals shrink by it; the phone bar hides meanwhile.

OAuth connection returns are the routing exception: the live attempt's `DeepLinkClaims` claim
receives them instead of the router. `/oauth/login`, its signed `oauth_query`, and its independence
from `ServerService` form the server contract.

`/oauth/consent` reads server-verified consent details before showing a registered app's name,
redirect origin and identity permissions, and offers the write access levels up to the requested one.
`HostedAuthService` submits the original signed query and the chosen scopes to Better Auth's
`oauth2.consent` API for both approval and denial; its client handles the provider's continuation
redirect. Settings → Access lists connected apps and API keys through one credential list and
revokes either. Missing hosted sessions return to `/oauth/login` with that query intact, so
password, OIDC, two-factor and account initialization continue through the existing hosted flow.
The page never uses an app name, redirect origin or scope read directly from the browser query.
First-party authorization still follows the provider's existing consent-skipping policy.

WebAuthn binds passkeys to the server's origin, so passkey sign-in and management run only on
hosted pages, and IP-address origins cannot be relying parties, so `deriveAuthMethods` withholds
passkeys there. `/oauth/login` offers a passkey button and email-field autofill when the browser
supports WebAuthn. `/oauth/passkeys` mirrors `/oauth/two-factor`: it requires a fresh sign-in on
the page (password and code, a passkey, or OIDC, which returns to the page through a
session-storage marker), manages the list, and signs that hosted session out when done. Native
settings open both pages in the system browser through `openHostedManagement`.

`RuntimeOAuthClientService` is the only runtime selector for first-party OAuth. Native builds accept
only `io.ryot.app` and `io.ryot.app.dev` and fail closed on an unknown application ID. The identifiers
and callback builders are shared with backend provisioning and deep-link filtering.

Web `/auth` redirects to the hosted login immediately. Native `/auth` waits for the user to continue
or change server, so dismissing the browser or completing logout returns to that choice instead of
reopening the hosted login.

A standard first-party login saves a deletion proof for that server and account. The client checks
the selected server at startup, on reconnect or return to the foreground, and every minute while
visible. Confirmed deletion clears the matching account's drafts, queued photos, device grants and
plugin storage, even after session expiry. A different active login stays signed in. Failed checks
leave local data intact. A device needs to have obtained a proof before deletion and must reconnect
to that server to clear local data.

Server administration impersonation uses dedicated web/native OAuth clients and replaces the current login. The
initiating client retains its PKCE verifier while `/oauth/impersonate` redeems a one-use handoff in the
hosted browser. The web verifier lives in tab-scoped storage, so the web admin opens the handoff in its own
tab; native shows the link to open in the system browser. The callback restarts the application document to discard the previous runtime. A
kernel banner shows the target and fixed expiry; stop and expiry return to locked Server administration without
restoring the previous login. Web tabs reload on session identity changes, but not token rotation;
authenticated requests reject stale user scopes.

`OAuthTokenService` owns one authorization record per server, including the session snapshot and
refresh/UserInfo flights. New authorizations replace the handle; token rotation retains it. Clears
invalidate it, and only the originating current handle can persist rotated tokens or publish a
profile. Storage mutations are serialized per server without holding the lock across HTTP requests.
`AuthService` projects that same record. Detached work survives navigation cancellation but cannot
restore a cleared login or overwrite a replacement login's tokens, profile, or access class.
Temporary storage read failures can be retried. An explicit clear disables in-memory restoration
until a new authorization commits, even if storage deletion fails.

### Server Compatibility

Native clients connect only to HTTPS servers. Onboarding adds `https://` to an address typed without
a scheme and rejects any other scheme, and a saved selection that isn't HTTPS is ignored, so the app
returns to onboarding. The web client uses the origin that served it.

App-store builds and self-hosted servers update independently, so native clients check the selected
server before any route runs. The root route's `beforeLoad` asks `ServerService.compatibility`, which
reads only `version` and `minimumClientVersion` from `/system/config` and applies `clientCompatibility`
from `@ryot-io/contract` to the client's own release (`ClientRelease`, the build's
`import.meta.env.RYOT_VERSION`). A client needs a server of its own major and at least its minor;
patches never differ in the API clients use, because new client-facing API ships only in minor
releases. An incompatible answer redirects to `/update-required`, which says
whether the app or the server needs updating, re-checks on **Try again** and returns to the original
destination once compatible, and offers **Change server**. While the check is slow, the root's
pending screen shows "Checking server…". A check that fails or takes longer than five seconds lets
navigation continue, so offline starts and unreachable servers fall through to the existing connection
errors, and that server isn't asked again for 30 seconds. Answers are kept per server until **Try
again**, connecting to a server, or the app resuming forgets them, so `/update-required` reuses the
root's answer. The web client is served by its own server and never checks.

The root `bun run build` and Capacitor sync resolve `RYOT_VERSION` or the Git description before
Turbo runs. Development and direct unversioned workspace builds use `WORKSPACE_VERSION`. Set
`RYOT_VERSION` to the release tag when syncing a native release.

### Native Text

Text that the operating system draws outside the WebView uses platform localization and follows the
device language. Everything the WebView renders, including Live Activity titles, statuses, values
and metric labels that plugins send over the bridge, uses the kernel and plugin catalogs in the
interface locale.

- The Live Activities widget extension keeps SwiftUI text in
  `RyotLiveActivities/Localizable.xcstrings` and its display name in
  `RyotLiveActivities/InfoPlist.xcstrings`. SwiftUI `Text` literals are localization keys. Other
  strings use `String(localized:)`, and the brand uses `Text(verbatim:)`. Both catalogs cover the
  authored interface locales; non-English entries are marked `needs_review` until native
  speakers check them.
- The App target's only native text is the English camera, location, microphone and photo library
  usage descriptions in `App/Info.plist`.
  Its display name is a per-configuration build setting, so it has no `InfoPlist.xcstrings`; a
  localized `CFBundleDisplayName` would override the Debug and Release names. `CFBundleLocalizations` in `App/Info.plist` lists the interface languages, so iOS can
  show system UI for the app, such as permission prompts and WebView form controls, in them.
- Android `res/values/strings.xml` holds only identity strings, marked `translatable="false"`.
- Android notification channel names are kernel messages (`client.device.alert-channel.*`), because
  Capacitor creates channels from JavaScript and Android stores channel names as plain text.
  `DeviceLifecycle` renders them in the interface locale and recreates both channels at startup and
  whenever the rendered names change. A failed naming is logged and retried with the latest names
  before the next alert is scheduled, so alerts never target a missing channel. Android keeps an existing channel's user settings and updates
  only its name. The unused `Default` channel that Capacitor's notification plugin creates keeps its
  English name.

To add a locale, add its kernel catalog (see the
[`kernel-messages` README](../../packages/kernel-messages/README.md)), add the language in Xcode
(which lists it in the project's `knownRegions`) and translate both widget catalogs, and add the
code to `CFBundleLocalizations`. Android needs `res/values-<locale>/strings.xml` only once it has
translatable strings. Xcode's String Catalog editor and Android Lint `MissingTranslation` report
gaps; neither is part of `bun run check`.

## Assets

`assets/icon-only.png` drives app and web icons, `assets/logo.png` drives adaptive foregrounds,
splash screens and the Android notification icon, and `assets/dev/logo.png` drives the iOS debug icon. Keep `logo.png` in RGBA format;
`capacitor-assets` otherwise composites its background incorrectly.

Run `bun run generate-assets` after changing source art. `tooling/generate-assets.ts` owns generation
and platform fixups; never hand-edit emitted `mipmap-*`, `drawable-*`, or `Assets.xcassets` output.

## Secure Storage

`OAuthStorage` holds pending web PKCE transactions in tab-scoped `sessionStorage`. Web uses an
`HttpOnly` application session cookie. A noncredential storage event tells sibling tabs to reload
when the browser session changes. Native uses the iOS Keychain or Android Keystore-backed AES-GCM
storage for tokens and pending transactions, disables Android backup, disables iCloud Keychain
synchronization, and uses this-device-only access after first unlock. A missing native storage
plugin fails rather than falling back to plaintext.

Native storage sets `setKeyPrefix("ryot_")` before use. The plugin strips that prefix when listing
keys, so pending transaction cleanup can use the same logical `ryot:oauth:*` keys in both runtimes.
The native adapter is dynamically imported.

Malformed records are removed. A Keychain or Keystore read failure reports no session but retains the
record, because a temporarily locked store must not delete a refresh token. Writes fail explicitly.
iOS keychain data survives app deletion, so reinstalling can restore the previous session.

Adding or removing a Capacitor plugin requires `bun run sync`; commit the regenerated Android Gradle
files and `ios/App/CapApp-SPM/Package.swift`.

## Commands

```sh
bun run dev              # web dev server on :3005
bun run generate-assets  # regenerate native and web assets
bun run sync             # build and copy the web bundle into native projects
bun run ios              # sync and run the iOS Debug variant
bun run android          # sync and run the Android Debug variant
```

### Draft Preview Frames

The bridge session applies the prepared page's restrictions to every contributor in the iframe.
A plugin draft preview frame accepts only inline and plugin queries, which its host's query handler
wraps in a `plugin-draft` source carrying the prepared `PluginDraftIdentity`, so they read with the
draft's schemas. A frame cannot send a `plugin-draft` source itself: the bridge protocol has none,
so the session fails the frame. The frame's catalogs replace the draft plugin's installed ones with
the prepared `draftCatalogs`.

A draft preview is a read-only frame (`runtime/page-frame.ts`). Every request its capabilities make
carries the `ryot-read-only-frame` header through the frame's `ApiScope`, so the server refuses all
writes, including operations, collection and entity writes, uploads and enrichment. The host makes no
write decision of its own; a refusal arrives as `read-only-frame`. Background reservations keep the
flag on their target and resend it for every attempt, including tray retries. A server refusal
settles the submission without offering a retry.

Kernel screens such as the entity picker and collection editors close without opening in draft
previews. These rules apply to imported plugins too. Ordinary plugin frames retain their
capabilities. The preview route `/_authenticated/plugin-preview/$pluginId` uses the same
document host and bridge lifecycle. A plugin draft preview keeps its identity and route path in the
`revisionId`, `draftRevision` and `path` search keys; the draft's navigation to its own routes stays
in the preview. Ryo shows each `plugin-preview` part as a card that opens the draft's root route
embedded (`EmbeddedPluginDraftPreview`) or full screen.

The embedded preview lays the draft out at phone width or the full width; compact layouts use phone
width. With Ryot Pro, the embedded and full-screen previews offer Capture: the bridge asks the frame
for an image of its visible viewport and accepts only a PNG within a size bound derived from
`PLUGIN_CAPTURE_MAX_EDGE`, `pages/capture` fits it to `PLUGIN_CAPTURE_MAX_EDGE`,
re-encodes it as a JPEG within `PLUGIN_CAPTURE_MAX_BYTES` and saves it at once as the draft's capture
in that layout, then `PreviewCaptureSheet` shows it. The frame renders itself with
`html-to-image`; its stylesheets load with `crossorigin` so their fonts are embedded, and images
its policy cannot fetch draw as a gray placeholder. The iframe host hands its open bridge's capture
to each new receiver, so a preview whose kept frame the shell reuses can still capture.

When the provider's model accepts images, the sheet also offers Send to Ryo with an optional note.
From Ryo's draft dialog it sends the capture to that conversation; from the full-screen preview it
starts a new conversation and opens the panel on it through `AssistantPanelContext`. Ryo's
transcript shows each sent capture's image, read by its capture ID, or that it is no longer
available.

## Ryo

`modules/assistant` owns the assistant panel, the `/assistant` routes and `/settings/assistant`
provider settings. Product copy names the assistant through `ASSISTANT_NAME`; routes and code say
`assistant`.

The shell owns `useAssistantPanel`, which opens the panel beside the content column on regular
layouts and as a `Modal` sheet on compact ones. It renders inside the shell's context providers so
drafts and previews resolve the edge and chrome. The sidebar and drawer "Ask" row, `Mod+J` (also
forwarded from plugin frames), the command center's Ask row and the activity-tray Review action all
open it. The panel keeps its last conversation while closed; the command center's ask starts a new
one with the typed question. "All conversations" closes the panel and opens the matching route.

`/assistant/new` starts a chat full screen; the first submission creates the conversation and
navigates to `/assistant/$conversationId`. Regular layouts keep the conversation list beside every
Ryo screen; compact layouts show the list at `/assistant` and push the start and thread screens.
`AssistantConversation` and `AssistantStart` own the transcript, composer and dialogs; the route
supplies an `AppScreen` frame and the panel supplies its own header and scroller. Both frames hold
the composer below the transcript and pass `followEnd`, keyed by the latest turn, to
`useFollowEnd`, which keeps the end in view until the reader scrolls back.

`AssistantSprite` draws Ryo with a mood. Conversation status maps to idle, working, waiting
(`awaiting-approval` or `awaiting-input`) or oops (`failed`); an active turn whose latest step is reasoning shows
thinking. A sprite that leaves working or thinking for idle hops for a moment. Reduced motion keeps
the poses without animation. `assistantActivityRecipe` feeds the sidebar row's mood and the
activity-tray entries for conversations awaiting approval or an answer.

The transcript pages messages newest first and renders `projectAssistantTranscript` output: the prompt, step
groups, Markdown replies, approvals, plugin drafts, messages sent mid-turn, a marker where earlier
context was summarized, the latest plan as a checklist and question cards, then the turn's queued
messages. Kernel tools are labeled here; capability
approvals use the owner's `title` and render input through `JsonSchemaValues`. A plugin activation
approval renders its recorded review through the plugin manager's `ActivationReview` instead, naming
referenced plugins from the client plugin catalog. Approval decisions
use the canonical call revision. Turn submission retains identical request IDs and inputs for
retries. While a turn works the composer offers Stop and still sends messages, which the
turn receives at its next step; while it awaits approval or an answer the dock points to the
pending card. A question card takes chosen options and free text and sends one answer per question.
Conversations awaiting approval or an answer set the sidebar row's waiting mood and add an
activity-tray entry unless that conversation is open in a route or the panel. Provider settings
include the context window and output limit, prefilled with the defaults.

`assistant-updated` live frames enter the existing scope-fenced entity-watch transport and refresh
canonical queries through `mutationCompleted`. Reconnect uses that same invalidation path. There is
no separate assistant connection or polling loop.

Plugin draft previews use `pages/runtime/embedded-preview`, which mounts `page-document-host` for
each built draft with the existing authenticated `srcdoc`, opaque origin, read-only draft authority
and cancellable bridge. Embedded frames do not publish shell titles, navigate the conversation or
register page shortcuts.
