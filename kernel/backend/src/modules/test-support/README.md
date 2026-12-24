# Test Support

This module exposes admin-gated operations used only by the end-to-end suite. They are a separate
API, `TestSupportApi`, that `boot/test-support.ts` adds under `/api/test-support` to the server the
suite starts. The shipped server and its API documentation do not contain them.

`listAutomationTriggers` inspects retained trigger records in pages of 100 using an optional
offset. These records are not available through the production RyotQL catalog.

`runReminderScan` calls the production notification recovery and reminder scan owners. It uses the
real clock, configured disablement and normal batching. It does not seed or rewrite lifecycle state.

`installSystemPlugin` installs a system plugin or replaces the active one with the same package ID,
through the synchronization that installs shipped plugins. `uninstallSystemPlugin` needs the exact
activation and refuses while integrations, entities or definitions still reference the plugin.
`reconcilePluginInstallations` gives users the installations those changes call for.

`enqueueSandbox` and `getSandboxResult` run an installed script directly as a user.
