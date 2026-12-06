# Architecture Decision Records

Each record states the standard, why it was chosen over the alternatives, and how it is enforced.

## ADR-001: Public SDK surface is not dead code by repository usage alone

- **Context:** Plugin SDK and Plugin Kit entry modules serve third-party plugin authors, so an export
  with no first-party caller may still be intended API.
- **Decision:** Unreferenced exports are deleted everywhere except the plugin-facing packages
  (`plugin-kit`, `plugin-backend-sdk`, `plugin-client-sdk`, `plugin-ui-sdk`). Unreferenced
  plugin-facing exports that the authoring docs do not mention are listed as pending confirmation.
- **Enforcement:** Review only; the plugin-facing packages are exempt from the unused-export gate.
- **Outcome:** The six candidates found in batch 1 were approved for deletion and removed in batch 7.

## ADR-002: Filtered test runs test only the selected packages

- **Context:** `test` depended on `^test`, so `turbo test --filter=<plugin>` also ran every
  upstream suite. Testing Media ran all 3,022 kernel-backend database tests, and under load that took
  37 minutes and produced only timeouts. Test tasks write no outputs, so `^test` only forced work.
- **Decision:** `test` depends on upstream `build` and `check` only. Affected-package runs name each
  package whose tests should run, as the root `AGENTS.md` workflow already asks. The e2e package keeps
  its `^transit` override. The CI website job selects `@ryot-app/website...`, so the suites of the
  website's dependencies that `^test` used to pull in (i18n, instance-contract, testing, ts-utils)
  still run there.
- **Enforcement:** `turbo.json`. To revert, restore `^test` in the root `test` task.

## ADR-003: Exported values must have an external consumer

- **Context:** About 530 exports were used only inside their own module. That widens every module's
  apparent interface and hides dead code from `noUnusedLocals`.
- **Decision:** An exported `const`, `let`, `function`, or `enum` needs a reference outside its
  module. Types, interfaces, and classes are exempt because composite declaration emit can need them
  (TS4023) even without importers. Also exempt: plugin-facing SDK entry modules (ADR-001), files
  re-exported with `export *` (the drizzle schema), tests and test support, type tests, the legacy
  migration directory, and framework-convention apps (website, docs, browser extension).
- **Enforcement:** `ci/unused-exports.ts` in `bun run check:tooling`.

## ADR-004: Machine ordering is code-unit order

- **Context:** `localeCompare` orders by the host's ICU locale, which is not guaranteed in the
  sandbox and differs across machines. That makes lock order, archive layout, and content hashes
  environment-dependent.
- **Decision:** Ordering of identifiers, keys, paths, slugs, timestamps, and hashes uses
  `compareCodeUnits` (`@ryot-app/ts-utils/order`, or `@ryot-app/plugin-kit/schema` for plugin
  code). Display collation is decided separately (T26).
- **Enforcement:** `ryot/no-locale-compare` in `.oxlintrc.json` for the backend, sandbox, server,
  and non-UI packages.
