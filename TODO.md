# TODO

Code and tooling follow-ups that wait on something outside this repository. Remove an entry once it is done.

## Waiting on upstream

- **Upgrade `fflate` past 0.8.3.** 0.8.4's streaming `Zip` clears the data-descriptor flag in the central directory but sets it in the local header, so `packages/plugin-archive` rejects every archive it writes. Upgrade once a release includes the fix. Tracked in [101arrowz/fflate#325](https://github.com/101arrowz/fflate/issues/325), fix in [#326](https://github.com/101arrowz/fflate/pull/326).
- **Re-enable `typescript/no-unsafe-class-instance-assignment`** in `.oxlintrc.json` once tsgolint follows intersection base types. It reports every Effect Schema subclass built with `.extend(...)`, such as `OperationRejected` and `ChangesConflict`, wherever their base error is expected. Tracked in [oxc-project/tsgolint#1606](https://github.com/oxc-project/tsgolint/issues/1606); possibly the same cause as [oxc-project/oxc#30685](https://github.com/oxc-project/oxc/issues/30685).
- **Re-enable `effecttsgo/experimental-api-usage` for `kernel/backend/src/modules/agent-tools/declarations.ts`** in `.oxlintrc.json` once Effect marks `Codegen` stable. Effect 4.2 removed `SchemaRepresentation.toCodeDocument`, and `Codegen` is the only API left that prints TypeScript types from a schema representation.
- **Replace Oxlint with `bun lint`** once it ships in a stable Bun release (it is on Bun's main branch, not in 1.4.5). Check before switching:
  - The `effecttsgo/*` rules come from `effect-tsgo patch --oxlint`, which patches the Oxlint binary; they need an equivalent under `bun lint`.
  - `.oxlintrc.json` loads `eslint-plugin-perfectionist` and `ci/oxlint/ryot-plugin.ts` as JS plugins and uses type-aware linting, which `bun lint` runs through `--type-aware`.
  - `oxlint-tsgolint` and the `oxlint` dependency go away.
- **Upgrade Capacitor to 9** once `@aparajita/capacitor-secure-storage` supports it. Its 8.0.1 `Package.swift` accepts only `capacitor-swift-pm` 8.x, which breaks Swift Package resolution for the iOS app, and it lists `@capacitor/*` ^8 as dependencies rather than peers. The upgrade also moves the native projects to Xcode 27, iOS 16, Android minSdk 26 and targetSdk 37, Android Gradle Plugin 9.4.1 and Gradle 9.8.2, re-hosts `RyotBridgeViewController` inside a SwiftUI `App`, and turns on R8 shrinking and edge-to-edge for Android release builds. Tracked in [aparajita/capacitor-secure-storage#32](https://github.com/aparajita/capacitor-secure-storage/issues/32).
- **Upgrade `deno_error` past 0.7.1** once `deno_core` stops pinning it exactly. `deno_core` 0.414 still requires `deno_error = "=0.7.1"` while 0.7.3 is out. See `kernel/sandbox/native/Cargo.toml`. No upstream issue found.
- **Drop `--no-turbofan` in the sandbox** once V8 interrupts TurboFan-optimized loops on `TerminateExecution`. See `kernel/sandbox/native/src/lib.rs` and [denoland/rusty_v8#2088](https://github.com/denoland/rusty_v8/issues/2088).
- **Generate the immutable-revision triggers with Drizzle** once it supports `CREATE TRIGGER`. Startup installs them after migrations today. See `kernel/backend/src/platform/db/immutable-revisions.ts` and [drizzle-team/drizzle-orm#843](https://github.com/drizzle-team/drizzle-orm/issues/843).
- **Use better-auth's admin-managed API key deletion** once it exists. See `kernel/backend/src/modules/accounts/auth/service.ts` and [better-auth/better-auth#7907](https://github.com/better-auth/better-auth/discussions/7907).
- **Drop `patches/bun-types@1.4.5.patch`** once `bun-types` declares the `Bun.connect` overload for an already-connected socket file descriptor. No upstream issue found.
