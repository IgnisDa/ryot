# TODO

Open work for mobile releases, the browser extension and upstream dependencies. Remove an entry once it is done.

## Mobile releases

### Local builds and signing

- [ ] **Prepare the build Mac.** Install the [configured Android SDK](kernel/client/android/variables.gradle).
  Add a [local preflight](kernel/client/tooling) that explains how to fix missing Xcode, iOS SDK,
  Java, Android SDK, Gradle or signing prerequisites. Confirm Apple Developer Program enrollment.
- [ ] **Align release versions.** Require an exact release tag in `RYOT_VERSION`, derive both public
  app versions from it and increment each platform's build number. Fail on invalid tags or a version
  mismatch with the Live Activities extension. Keep client and server versions separate in Settings.
- [ ] **Build and sign locally.** Add commands to build the client, sync Capacitor, apply release
  settings and produce a signed Android App Bundle and an iOS archive with a distribution export.
  Check signatures, identifiers, icons, versions and extension packaging. Document commands and
  output paths in the [native build guide](kernel/client/README.md#native-builds). Keep credentials
  outside the repository and upload and submit manually.

### Store decisions and disclosures

- [ ] **Resolve [Apple's plugin rules](https://developer.apple.com/app-store/review/guidelines/#third-party-software).**
  Plugins can use all five [device capabilities](kernel/client/README.md#plugin-permissions) on iOS.
  Record which of them Apple permits under 4.7.2 and disable the rest before submitting the app.
  - Ask whether one consent prompt naming every plugin in a shared JavaScript environment satisfies 4.7.3.
  - Clarify indexing and universal links for private and self-hosted plugins under 4.7.4. Keep private catalogs private.
  - Decide how plugins declare age ratings and how to restrict underage access under 4.7.5, including private and Ryo-generated plugins.
- [ ] **Decide on store billing.** Check Cloud and self-hosted Pro purchases, unlocks and links against
  [Apple 3.1](https://developer.apple.com/app-store/review/guidelines/#business) and
  [Google Play payments](https://support.google.com/googleplay/android-developer/answer/9858738?hl=en).
- [ ] **Review Cloud sign-in.** Check the login options offered on iOS against
  [Apple 4.8](https://developer.apple.com/app-store/review/guidelines/#login-services) and decide whether to add Sign in with Apple.
- [ ] **Prepare store disclosures.** Confirm Google Play closed testing eligibility. Check permissions,
  the privacy manifest, privacy disclosures, age ratings, health declarations and listing disclaimers against both signed builds.

### Cloud rollout

- [ ] **Verify deployment before enabling Cloud deletion.** Check a self-hosted VPS and manually
  connect to Cloud. Stop rollout unless `https://app.ryot.io/api/system/config` returns
  `"deployment": "cloud"`. Test both payment providers and confirm that deleting Cloud leaves
  independent self-hosted purchases intact.
- [ ] **Confirm retention and recovery.** Verify analytics retention and statutory billing periods.
  Test the [deletion and restore procedures](apps/website/README.md#account-deletion) before publishing
  the targets of 24 hours for live deletion and 30 days for recovery copy expiry. Check production
  [Umami collection receipts](apps/docs/src/content/docs/self-hosting/telemetry.md) after deployment.
- [ ] **Prepare moderation.** Deploy the [Ryo reporting endpoint](apps/website/README.md#ryo-reports),
  configure trusted proxies and verify that request bodies stay out of logs. Assign Cloud reviewers,
  escalation contacts and response targets. Document how to remove harmful plugins and verify
  [content reports](kernel/backend/src/modules/content-reports/README.md) through resolution on Cloud.

### Review on signed devices

- [ ] **Rehearse on clean Android and iOS devices.** Use ordinary disposable accounts with sample data
  and Pro access. Test installation, upgrade, sign-in, server switching, analytics withdrawal,
  Ryo consent and reporting, both deletion paths and device cleanup after reconnecting.
- [ ] **Test plugin permissions and fallbacks.** Install a plugin, deny and revoke access, then test
  permitted features on physical devices. With optional capabilities disabled, open **Next workout**
  from Home, start a rest timer, background the app, return and save. Check the deadline, repeated
  prompts, stale alerts and [Live Activities](kernel/client/README.md#ios-live-activities).
- [ ] **Check restricted media and reporting.** Test search, direct links, Home, the library, cached
  images, notifications, hidden titles and administrator reports. Verify that editing progress or a
  rating preserves hidden reviews on web. Check explicit audio labels, unknown classifications,
  report resolution and whether blocked titles stay hidden.
- [ ] **Write reviewer instructions.** Verify each flow without developer tools. Record the release
  tag, build numbers, devices, OS versions, results, unavailable features and outstanding blockers.

## Browser extension

- [ ] **Publish to the Chrome Web Store.** The store rejects a manifest `key` on a first upload and
  assigns its own, which changes the sign-in redirect address. After that upload, replace the key in
  [`identity.ts`](apps/browser-extension/src/identity.ts) and the address in
  [`oauth.ts`](packages/contract/src/oauth.ts) with the store's. Servers accept only the addresses they
  were built with, so release one with the new address before announcing the listing.

## Waiting on upstream

- **Record usage for rounds with malformed tool arguments** once Effect's AI clients pass on a tool call whose arguments aren't JSON instead of failing the stream ([Effect-TS/effect#12107](https://github.com/Effect-TS/effect/issues/12107)). Until then, `kernel/backend/src/modules/assistant/provider-model.ts` rebuilds the call from its streamed arguments, drops any later calls in that response and records the round without usage.
- **Revisit Umami retries** only if [Umami adds event idempotency](https://github.com/umami-software/umami/issues/4923). Keep daily delivery best-effort to avoid double-counting totals.
- **Upgrade `fflate` past 0.8.3.** 0.8.4's streaming `Zip` clears the data-descriptor flag in the central directory but sets it in the local header, so `packages/plugin-archive` rejects every archive it writes. Upgrade once a release includes the fix. Tracked in [101arrowz/fflate#325](https://github.com/101arrowz/fflate/issues/325), fix in [#326](https://github.com/101arrowz/fflate/pull/326).
- **Re-enable `experimentalApiUsage` for `kernel/backend/src/modules/agent-tools/declarations.ts`** in `tsconfig.effect.json` once Effect marks `Codegen` stable. Effect 4.2 removed `SchemaRepresentation.toCodeDocument`, and `Codegen` is the only API left that prints TypeScript types from a schema representation.
- **Upgrade Capacitor to 9** once `@aparajita/capacitor-secure-storage` supports it. Its 8.0.1 `Package.swift` accepts only `capacitor-swift-pm` 8.x, which breaks Swift Package resolution for the iOS app, and it lists `@capacitor/*` ^8 as dependencies rather than peers. The upgrade also moves the native projects to Xcode 27, iOS 16, Android minSdk 26 and targetSdk 37, Android Gradle Plugin 9.4.1 and Gradle 9.8.2, re-hosts `RyotBridgeViewController` inside a SwiftUI `App`, and turns on R8 shrinking and edge-to-edge for Android release builds. Tracked in [aparajita/capacitor-secure-storage#32](https://github.com/aparajita/capacitor-secure-storage/issues/32).
- **Upgrade `deno_error` past 0.7.1** once `deno_core` stops pinning it exactly. `deno_core` 0.414 still requires `deno_error = "=0.7.1"` while 0.7.3 is out. See `kernel/sandbox/native/Cargo.toml`. No upstream issue found.
- **Drop `--no-turbofan` in the sandbox** once V8 interrupts TurboFan-optimized loops on `TerminateExecution`. See `kernel/sandbox/native/src/lib.rs` and [denoland/rusty_v8#2088](https://github.com/denoland/rusty_v8/issues/2088).
- **Generate the immutable-revision triggers with Drizzle** once it supports `CREATE TRIGGER`. Startup installs them after migrations today. See `kernel/backend/src/platform/db/immutable-revisions.ts` and [drizzle-team/drizzle-orm#843](https://github.com/drizzle-team/drizzle-orm/issues/843).
- **Use better-auth's admin-managed API key deletion** once it exists. See `kernel/backend/src/modules/accounts/auth/service.ts` and [better-auth/better-auth#7907](https://github.com/better-auth/better-auth/discussions/7907).
- **Drop `patches/@wxt-dev%2Fauto-icons@2.0.0.patch`** once a release after 2.0.0 awaits creating the icons directory, as the package's `main` branch already does. Without it, a browser extension build on a busy machine can write an icon before the directory exists.
- **Drop `patches/bun-types@1.5.0.patch`** once `bun-types` declares the `Bun.connect` overload for an already-connected socket file descriptor. No upstream issue found.
