# Architecture Decision Records

Each record states the standard, why it was chosen over the alternatives, and how it is enforced.

## ADR-001: Public SDK surface is not dead code by repository usage alone

- **Context:** Plugin SDK and Plugin Kit entry modules serve third-party plugin authors, so an export
  with no first-party caller may still be intended API.
- **Decision:** Unreferenced exports are deleted everywhere except the plugin-facing packages
  (`plugin-kit`, `plugin-backend-sdk`, `plugin-client-sdk`, `plugin-ui-sdk`). Unreferenced
  plugin-facing exports that the authoring docs do not mention are listed as pending confirmation.
- **Enforcement:** Review only; the plugin-facing packages are exempt from the unused-export gate.

## ADR-002: Filtered test runs test only the selected packages

- **Context:** `test` depended on `^test`, so `turbo test --filter=<plugin>` also ran every
  upstream suite. Testing Media ran all 3,022 kernel-backend database tests, and under load that took
  37 minutes and produced only timeouts. Test tasks write no outputs, so `^test` only forced work.
- **Decision:** `test` depends on upstream `build` and `check` only. Affected-package runs name each
  package whose tests should run, as the root `AGENTS.md` workflow already asks. The e2e package keeps
  its `^transit` override.
- **Enforcement:** `turbo.json`. To revert, restore `^test` in the root `test` task.
