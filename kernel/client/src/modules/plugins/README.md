# Plugin client services

Executable workspace menus use ready, non-hidden installations. Direct routes retain exact local
plugin IDs; a hidden or quarantined entry is never resolved through a matching metadata name.
Client code, operations, device storage, and prepared-page freshness use exact local ownership.

`/settings/plugins` is a kernel-owned management screen. It reads `pluginInstallationsRecipe`,
including unavailable private installations, independently of the executable workspace catalog,
with pending activations, plugin workspaces and the account publisher.
Management renders metadata and retained state without preparing or loading plugin client code.
Hidden intent, health, incompatibility reason, and completed initialization are separate fields.

State, configuration, package updates, and removal use exact installation IDs. Install and package
updates share one archive wizard: upload, server inspection, the manifest summary with risk
warnings and an explicit acknowledgement, then the plugin config schema form. Package updates carry
the displayed source hash and the inspected upload token. Configuration edits use the same schema
form and replace the stored config; blank secrets keep their stored values. System package configuration,
updates, and removal remain deployment administrator actions. Removal requires confirmation and
retains the backend's reference checks; there is no forced removal. Successful commands refresh
server state rather than assuming a recovery completed or initialization ran again.

Each private plugin's card marks a draft whose latest build failed, that waits for approval, or
that was built but isn't active, and offers its preview and read-only source. Plugins never
activated are listed as drafts, named from their built revision's catalogs, with preview, source
and a confirmed discard fenced on the shown draft revision. The source view lists the workspace's
files a page at a time and loads one file's text at a time with line numbers; files that aren't text aren't shown.
The publisher is editable while `PUT /plugins/publisher` would accept a change.
