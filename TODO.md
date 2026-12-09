# TODO

Code and tooling follow-ups that wait on something outside this repository. Remove an entry once it is done.

## Waiting on upstream

- **Upgrade `fflate` past 0.8.3.** 0.8.4's streaming `Zip` clears the data-descriptor flag in the central directory but sets it in the local header, so `packages/plugin-archive` rejects every archive it writes. Upgrade once a release includes the fix. Tracked in [101arrowz/fflate#325](https://github.com/101arrowz/fflate/issues/325), fix in [#326](https://github.com/101arrowz/fflate/pull/326).
- **Replace Oxlint with `bun lint`** once it ships in a stable Bun release (it is on Bun's main branch, not in 1.4.5). Check before switching:
  - The `effecttsgo/*` rules come from `effect-tsgo patch --oxlint`, which patches the Oxlint binary; they need an equivalent under `bun lint`.
  - `.oxlintrc.json` loads `eslint-plugin-perfectionist` and `ci/oxlint/ryot-plugin.mjs` as JS plugins and uses type-aware linting, which `bun lint` runs through `--type-aware`.
  - `oxlint-tsgolint` and the `oxlint` dependency go away.
- **Move the Ryot lint plugin tests into `packages/testing`** after the switch to `bun lint`. `ci/oxlint/ryot-plugin.test.mjs` runs under `node --test` in the root `check:tooling` script because Oxlint's `RuleTester` does not run on Bun. Its TODO points at [oxc-project/oxc#26740](https://github.com/oxc-project/oxc/issues/26740), which was closed as not planned: Oxlint no longer supports Bun, so that fix will never ship.
- **Drop `--no-turbofan` in the sandbox** once V8 interrupts TurboFan-optimized loops on `TerminateExecution`. See `kernel/sandbox/native/src/lib.rs` and [denoland/rusty_v8#2088](https://github.com/denoland/rusty_v8/issues/2088).
- **Generate the immutable-revision triggers with Drizzle** once it supports `CREATE TRIGGER`. Startup installs them after migrations today. See `kernel/backend/src/platform/db/immutable-revisions.ts` and [drizzle-team/drizzle-orm#843](https://github.com/drizzle-team/drizzle-orm/issues/843).
- **Use better-auth's admin-managed API key deletion** once it exists. See `kernel/backend/src/modules/accounts/auth/service.ts` and [better-auth/better-auth#7907](https://github.com/better-auth/better-auth/discussions/7907).
- **Drop `patches/bun-types@1.4.5.patch`** once `bun-types` declares the `Bun.connect` overload for an already-connected socket file descriptor. No upstream issue found.
