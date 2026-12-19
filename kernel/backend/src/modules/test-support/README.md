# Test Support

This module exposes admin-gated operations used only by the end-to-end suite.

`listAutomationTriggers` inspects retained trigger records in pages of 100 using an optional
offset. These records are not available through the production RyotQL catalog.

`runReminderScan` calls the production notification recovery and reminder scan owners. It uses the
real clock, configured disablement and normal batching. It does not seed or rewrite lifecycle state.

`installSystemPlugin`, `updateSystemPlugin`, `uninstallSystemPlugin`, and
`reconcilePluginInstallations` retain system-only semantics. System updates require the active
source hash; private updates use the owner's exact installation ID.
