# Architecture Decision Records

Each record states the standard, why it was chosen over the alternatives, and how it is enforced.

## ADR-001: Public SDK surface is not dead code by repository usage alone

- **Context:** Plugin SDK and Plugin Kit entry modules serve third-party plugin authors, so an export
  with no first-party caller may still be intended API.
- **Decision:** Unreferenced exports are deleted everywhere except the plugin-facing packages
  (`plugin-kit`, `plugin-backend-sdk`, `plugin-client-sdk`, `plugin-ui-sdk`). Unreferenced
  plugin-facing exports that the authoring docs do not mention are listed as pending confirmation.
- **Enforcement:** Review only; the plugin-facing packages are exempt from the unused-export gate.
