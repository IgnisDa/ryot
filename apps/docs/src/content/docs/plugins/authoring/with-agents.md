---
title: Build plugins with an agent
description: How Ryo and AI apps connected over MCP create, change, try and switch on private plugins with Ryot's plugin tools.
sidebar:
  label: Building with agents
  order: 9
---

Ryo and AI apps [connected over MCP](/concepts/mcp) can build private plugins for the account they
work in, with the same source, build and checks as a plugin you write yourself. Nothing runs on the
agent's side: the source lives on the server, and the server builds it. Ryot gives every agent the
same guidance before it starts. Agents read this guide and the rest of the plugin authoring guide
and reference with `read_docs`, as `plugins/<page>` topics such as `plugins/with-agents`,
`plugins/manifest` and `plugins/reference`. The `client-sdk` topic lists the imports a screen can
use, and each import has a topic with its signatures.

Building plugins needs [Ryot Pro](/self-hosting/pro-key). Read-only and demo access can only read
plugins with `plugin_read`, export them with `plugin_export` and see their preview captures with
`plugin_capture`; every other plugin tool is hidden from them.

## Workspaces and drafts

Every private plugin has a **workspace**: its source files on the server, called the **draft**,
and the last build of that draft. Creating a plugin with `plugin_create` makes one, and installing,
updating or [pushing](/plugins/authoring/building-and-distributing#push-it-to-your-server) a plugin
replaces its draft with the archive's source. Uninstalling a plugin deletes its workspace. System
plugins have no workspace and can't be changed, but agents can read their source.

A plugin installed from someone else's archive, under another publisher than the account's, has a
read-only draft: `plugin_write` and `plugin_edit` answer `publisher-mismatch`, with an instruction
naming the plugin's publisher. Its author's archives still update it. The person can edit it if they
set their publisher to match in **Settings → Plugins**, which they should only do if they are its
author. Otherwise, to change what it does, [extend it](#extend-another-plugin).

The draft holds the package's source files under `manifest/`, `backend/`, `shared/` and `client/`,
with `manifest/plugin.ts` as the manifest and the message catalogs in `shared/messages/`. It has no
`package.json`, tests, fixtures or `shared/messages.generated.ts`: the build generates the
`catalogMessage` builder. A draft holds up to 2,048 files, each up to 1 MiB, 16 MiB in total. See
[Source roots](/plugins/reference/package-layout#source-roots).

Each draft has a **draft revision** that starts at 1 and goes up with every change. Every change and
activation names the revision it builds on, so two agents, or an agent and a push, never overwrite
each other: a call made with an older revision fails with `draft-revision-stale` and the current
`draftRevision`. Read the plugin again, then repeat the change on the current draft.

A draft stays private until it is activated. Building it never changes the plugin the person runs,
and nothing it declares takes effect.

## The tools

| Tool              | What it does                                                                  |
| ----------------- | ----------------------------------------------------------------------------- |
| `plugin_read`     | Lists drafts and installed system plugins, summarizes one, or reads a file.   |
| `plugin_create`   | Creates a plugin from a template and builds it.                               |
| `plugin_write`    | Creates or replaces whole files, then builds the draft.                       |
| `plugin_edit`     | Changes files with text edits, then builds the draft.                         |
| `plugin_try`      | Dry-runs one of the draft's actions or queries on real data, writing nothing. |
| `plugin_activate` | Switches the plugin to the draft's build, or asks the person to approve it.   |
| `plugin_export`   | Returns a short-lived link that downloads the plugin's source to share.       |
| `plugin_capture`  | Shows the latest capture the person took of the draft's preview.              |

Drafts need no approval to create or change. Activation needs it only when the build can do more
than the active plugin or changes stored data.

### Read a plugin

`plugin_read` without a `pluginId` lists the account's drafts as `plugins` and the system plugins
installed for it as `installed`. With a `pluginId`, it returns the package ID, the plugin's English
name and every file with its line count; for a draft, also the `draftRevision`, the last build with
its diagnostics, and the built, active and pending revisions. Add a `path` to read that file's
numbered lines, from `offset` (1-based) for up to `limit` lines (at most 2,000). Another account's
plugins can't be read.

The summary's `api` describes the active plugin, which plugins that depend on it build against: its
client exports, operations, declared queries, item types, and dependencies with the plugin ID each
resolves to. `draftDiffers` is true when the draft has changes the active plugin doesn't.

### Create a plugin

`plugin_create` takes a `template`, the plugin's English `name` and a `slug`. The package ID is
`<publisher>/<slug>`: the slug follows the
[package ID segment rules](/plugins/reference/package-layout#package-id), and the publisher is the
account's. An account without a publisher gets one from its account name when it creates its first
plugin. The person can change it in **Settings → Plugins** until they have plugins of their own.

| Template   | Starts with                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| `blank`    | A home screen and nothing else.                                                                          |
| `tracker`  | An item type with a `logged` event, a `log-item` action and a home screen that lists items with **Log**. |
| `screen`   | A screen over data the person already has: the items they added most recently.                           |
| `provider` | An item type filled by a metadata provider that searches `https://api.example.com`, with **Add item**.   |

Every template builds as it is, so start from the closest one and change it. Template screens read
their data through the manifest's declared queries with `client.data.queryDeclared`. Keep
to that when you add or change a screen; see
[Read declared queries from screens](/plugins/reference/queries#read-declared-queries-from-screens).

### Change files

Both tools take the `pluginId` and the `expectedDraftRevision` they build on:

- `plugin_write` takes `files`, each `{ path, text }` with its UTF-8 source, and creates or replaces
  them.
- `plugin_edit` takes `edits`, applied in order. `{ path, oldText, newText }` replaces text that
  occurs exactly once, or every occurrence with `replaceAll: true`. `{ path, text }` creates or
  overwrites a file, and `{ path, delete: true }` removes one. If an edit can't apply, nothing
  changes.

Prefer `plugin_edit` for changes to existing files.

### Read the build

`plugin_create`, `plugin_write` and `plugin_edit` all return the new `draftRevision` and its build:

- A failed build lists its `diagnostics`, each with its phase, code, message and, where it has one,
  its file, line and column. Fix them with another edit at the returned revision. `lint` diagnostics
  name the rule a source breaks, such as `react-hooks/exhaustive-deps` or
  `@typescript-eslint/no-floating-promises`; fix the code, since comments that suppress a check fail the
  build too.
- A successful build returns the staged `revisionId`, its `warnings`, and its `changes`: what the
  build can do that the active plugin can't, such as a new site, action, schedule or data type. For a
  plugin that was never activated, that is everything it does.

The server builds a draft exactly as it builds an installed archive, with the checks described in
the [CLI reference](/plugins/reference/cli#build-steps). The person sees the build's problems, the
source and **Preview** in **Settings → Plugins**.

## Preview a draft

When a build succeeds and the plugin has a screen at its root route (`/`), Ryo shows the draft in
the chat with **Open preview**. In **Settings → Plugins**, every draft with such a screen has
**Preview**.

A preview shows the draft's screens with the person's real data, read-only: its queries see the
draft's own data types, but actions and other changes are refused. Try actions with `plugin_try`
instead. [Device storage](/plugins/authoring/screens#device-storage) is the exception: a preview reads
and writes the same values on this device as the active plugin, so keep anything that matters on
the server.

To show an agent what a screen looks like, the person chooses **Capture** in the preview. Ryot keeps
the latest capture of each layout, phone or full width. `plugin_capture` returns the newest capture,
or the one for `layout`, as an image with the `draftRevision` it shows; `stale` is true once the
draft has changed since. Ryo has `plugin_capture` only when its model accepts images.

## Try actions and queries

`plugin_try` runs one action or one declared query of the build at `draftRevision`, as the person
would run it. Give exactly one of them:

- `operation`, the action's slug, with its `input` (`{}` when omitted). Only `auth: "user"` actions
  can be tried.
- `query`, the name of one of the draft's own declared queries, document or computed, with its
  `arguments` and `pages`, as `client.data.queryDeclared` sends them.

`draftRevision` must be that of the draft's latest successful build; otherwise the call fails with
`draft-revision-stale`.

A dry run reads the person's real data, including the draft's own data types. An action uses the
configuration the person entered for the plugin, or none for a plugin that was never activated. Its
outbound HTTP calls happen, but only to origins that both the draft and the plugin's active version
allow, so a plugin that was never activated reaches none, and an origin the draft adds is refused
until the person approves it by activating the draft. Host calls that store values
or act elsewhere, such as `setCachedValue` or `claimPersistentValue`, are refused with
"`<capability>` is not available to dry runs".

The changes an action returns are checked as if Ryot were saving them, including the active
plugins' policies, and then discarded: nothing is written, no notification is sent and nothing is
scheduled. The draft's own policies don't run. The result has the `status`, and either the
`reason` the run failed or was refused, or what it returned: an action's `logs` and `output` with
`changes`, a count of the items each part of the change set would write by schema, or a query's
`response`, one page of each of its result sets. Every result also has `timing`: `totalMs` for the
whole call and, for a completed query, `pageMs` for reading that page, which agents add up across
pages to measure how fast a screen loads. A dry run that succeeds can still be refused
when the action runs for real, by checks that need the data locked, such as a newer change to the
same item.

A completed dry run marks that action or query as tried. It stays tried through later builds until
its manifest entry or its script's code changes, or a Ryot upgrade rebuilds its scripts.

## Activate a plugin

`plugin_activate` takes the `pluginId` and the `draftRevision` of the draft's latest successful
build, and makes that build the plugin the person runs. A plugin activated for the first time is installed and
finishes setting up in the background, as after an install.

First it checks that every action and declared query the build adds or changes over the active
plugin was [tried](#try-actions-and-queries). If any wasn't, the call returns `status: "untried"`
with `untried`, each as `{ kind, name }` with `kind` `operation` or `query`, and activates nothing.
Try them, then call again. An agent that can't try one, such as an action whose input only the
person knows, calls again with `acknowledgeUntried: true` after that answer; acknowledging before it
still returns `untried`. Any review the person approves, in the chat or later in Ryot, then says how
many went untried, without naming them. `auth: "integration"` actions can't be tried, so they
never count.

It takes effect straight away when the build's `changes` are empty and activating it changes none
of the person's stored data. Otherwise the person approves the full review first: everything the
build can newly do, and how many of their items, events and other records it deletes or changes.
Where they approve depends on how the agent is connected:

| Agent                                           | Approval                                                                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ryo                                             | Ryo pauses and shows the review in the chat, with **Approve** and **Decline**.                                                                                                              |
| An AI app with **Ask before each change**       | The app shows Ryot's confirmation prompt with the review. An app that can't show it can't activate plugins that need approval.                                                              |
| An AI app with **Allow changes without asking** | The call returns `status: "pending"` with the review. The build waits under **Waiting for approval** in **Settings → Plugins**, and Ryot notifies the person. Tell them to review it there. |

A declined review leaves the active plugin as it was. If the review grows after the person approved
it, for example because more of their stored data is affected, the call returns `status: "changed"`: call
`plugin_activate` again so they can review the new changes. The person can also approve or decline
a waiting build themselves, as for any
[plugin waiting for approval](/plugins/installing#approve-a-plugins-changes).

Agents never enter a plugin's settings. The person fills them in under **Configuration** in
**Settings → Plugins**.

## Extend another plugin

To add to a plugin the person already has, build a new plugin that depends on it rather than
changing it. The plugin you extend keeps its data, and its own updates still arrive.

1. Find it with `plugin_read`: a system plugin under `installed`, or one of the account's private
   plugins under `plugins`. The summary's `api` lists what you can build on: its client exports,
   operations, declared queries and item types. Read an export's source to learn its props.
2. Create your plugin with `plugin_create` and declare the plugin you extend under `dependencies` in
   `manifest/plugin.ts`, by its package ID: scope `system` for a system plugin, and `user` for a
   private plugin, including one installed from someone else's archive. See
   [Dependencies](/plugins/reference/package-layout#dependencies).
3. Build on it:
   - Screens import its client exports as `@ryot-io/plugins/<alias>/<export>`.
   - Declared queries read its item types through a `package` reference to the dependency.
   - Screens change its data by calling its operations with `client.operations.invoke` and its
     package ID. Your own backend code can't write its item types.

The build type-checks imports against the source of the dependency's active version, not its draft;
`draftDiffers` in its `api` says whether they differ. Importing an export it doesn't have fails with
`RYOT_CLIENT_PLUGIN_EXPORT` at the import, naming the export and listing the ones it has. A
dependency that isn't active, or a private plugin of another account, fails the build with
`dependency-unavailable`.

Activating a build that adds a dependency or imports another of its exports needs the person's
approval. Updates of the dependency never change your plugin's data. While your plugin depends on
it, Ryot refuses an update of it that removes a client export, an operation, or an item type your
plugin's queries browse. Other changes, such as a removed declared query or a changed property
type, can make your plugin show errors or nothing until you update it. Declare your own manifest
queries over the dependency's item types rather than relying on its declared queries.

## Share a plugin

`plugin_export` gives the person a link that downloads one of their private plugins as a `.zip`
archive, which anyone with Ryot Pro can
[install on their own server](/plugins/installing#install-a-plugin). Without `draftRevision` it
exports the active plugin. With `draftRevision` it exports the draft's build at that revision, which
must be the draft's latest build and must have succeeded.

The result has the `packageId`, the `contentHash` of the exported version, the archive's
`fileName`, the download `url`, and `expiresAt`, 30 minutes after the call. Give the person the
link, and tell them that **Export** on the plugin in **Settings → Plugins**, or **Download draft**
for a draft, downloads it again once the link expires. A plugin that isn't active returns `status: "inactive"` when called without
`draftRevision`; a draft revision whose build failed or isn't the latest returns `build-failed` or
`stale`. Each comes with an `instruction`.

The archive holds the plugin's source files under its own package ID, without compiled code: the
recipient's server builds it. It doesn't include the plugins it depends on, which the recipient
needs to have too.

## Discard a draft

There is no tool to delete a plugin. In **Settings → Plugins**, the person can **Discard** a draft of
a plugin that isn't installed, which deletes its source, or uninstall an installed one.

For a plugin whose items belong on shared pages, ask the agent which
[fields people can share](/plugins/authoring/screens/#let-people-share-your-items) and why.
Share one of your own items to check the page before you give anyone a link.
