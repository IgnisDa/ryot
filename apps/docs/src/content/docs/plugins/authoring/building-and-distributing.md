---
title: Build and share your plugin
description: Build a plugin archive, version it, translate it and share it with other Ryot users.
sidebar:
  label: Building and sharing
  order: 8
---

A finished plugin is a single `.zip` archive that anyone with [Ryot Pro](/self-hosting/pro-key) can
install from **Settings → Plugins**.

## Build the archive

From your plugin folder:

```sh
bun run build
```

This runs `ryot plugin build`, which checks your messages, manifest, code, data types and queries,
lints your code, then writes the archive to `dist/<publisher>/<name>.zip`. The archive contains your
source files, without tests or fixtures. Building the same source twice gives the same archive.

When someone installs or updates your plugin, their Ryot server builds it again from those source
files, with the same checks. If the build fails there, Ryot lists each problem with its file, line
and column instead of installing the plugin.

Useful options, passed after `bun run build`:

- `--output <path>` writes the archive to a file of your choice.
- `--cache` also stores the compiled code, the manifest and the compiled message catalogs. Only the
  plugins that ship with Ryot use it; servers build the plugins people install from source and
  ignore it.
- `--watch` rebuilds whenever you save a file.

The [CLI reference](/plugins/reference/cli) has every detail.

## Push it to your server

While you work on a plugin, skip the archive and send the source straight to your own Ryot server:

```sh
RYOT_API_KEY=<your API key> bunx ryot plugin push --server https://ryot.example.com
```

The key comes from **Settings → Access** and must **Allow changes without asking**. You can set
`RYOT_SERVER_URL` instead of passing `--server`. Your server builds the source, then installs the
plugin for you, or updates it if you already have a plugin with the same package ID. If the build
fails, the command lists each problem with its file, line and column. Add `--check` to run the
same checks on your computer first.

Your account keeps one publisher for the plugins you push. Your first push sets it from the package
ID, and later pushes must use the same publisher.

A plugin pushed for the first time starts with empty settings, so if its `configSchema` requires a
value, install it once from **Settings → Plugins** and push updates after that.

A push takes effect straight away when it adds nothing the plugin can do, such as a new site,
schedule, hook or data-changing operation, and changes none of your stored data. Otherwise the
command prints `waiting for approval in Ryot`, and the new version waits under
**Waiting for approval** in **Settings → Plugins** until you approve it there.

## Version it

- **Package ID.** `metadata.packageId` is permanent. People update your plugin by uploading an
  archive with the same package ID. If you fork someone else's plugin, choose your own publisher
  name.
- **Version.** `metadata.version` is shown to people when they install or update, as in
  "v0.1.0 → v0.2.0". Raise it with every release so they can tell builds apart.
- **Data type changes need approval.** An update may add entity types, properties, events and
  relationships freely. It may also remove them, change a property's type or narrow the values it
  accepts: people then approve the update after seeing how many of their records it deletes or
  changes. Ryot refuses changes it can't apply to stored data, such as a new required property
  without a default or a change to a type's rules.

## Match the Ryot version

The archive records the version of the `@ryot-io/cli` that built it. A Ryot server runs an archive
built with the same major version and the same or an earlier release: an archive built with Ryot
11.2 runs on 11.2 and every later 11.x server. Ryot 11.1 refuses it with "This archive needs Ryot
11.2.0 or later.", and Ryot 12 asks for a rebuild.

Within a major version, the plugin SDKs, the way your screens talk to Ryot and the manifest only
gain features; anything that would break a plugin waits for the next major version. Screens ignore
details a newer Ryot sends that they don't know, so a screen built with an earlier release keeps
working. So build with
the oldest Ryot version you want to support, and rebuild when a new major version comes out. Keep
every `@ryot-io/*` package at that one version:

```sh
RYOT_VERSION=11.0.1
bun add --exact @ryot-io/plugin-client-sdk@$RYOT_VERSION @ryot-io/plugin-kit@$RYOT_VERSION @ryot-io/plugin-ui-sdk@$RYOT_VERSION
bun add --exact --dev @ryot-io/cli@$RYOT_VERSION
```

Include every other `@ryot-io/*` package your plugin uses, such as `@ryot-io/plugin-backend-sdk`.
Packages under the `develop` tag are built from Ryot's latest code; an archive built with them runs
on a `develop` image built from the same or a later commit, and on later releases with the same
major version.

## Translate it

Add a catalog per language next to `en.json`, such as `shared/messages/de.json` or
`shared/messages/pt-BR.json`. Each translation must use the same placeholders as the English
message. Ryot shows the reader's language when it is available and falls back to English. The
build also generates an `en-XA` pseudo-locale from your English catalog. See
[Messages](/plugins/reference/messages).

## Share it

Send people the `.zip` file, for example as a release download. For a plugin you pushed or built
with an [agent](/plugins/authoring/with-agents#share-a-plugin), choose **Export** on it in
**Settings → Plugins** to download the same kind of archive from your server: the source of the
version you run, under its package ID. **Download draft** does the same for a draft that built but
isn't switched on yet. Archives don't include the plugins yours depends on, so the people you share
it with need those too.

Before they install it, Ryot shows them the plugin's name, version, package ID and description, and
what it can do: the sites it can send data to, the operations that change data, its crons and hooks,
the data types it adds, and the plugins it depends on. It warns them that the plugin can read and
change all of their data and send it to those sites. Help them decide to trust you:

- Publish the source code, so people can read it and build the archive themselves.
- Write clear operation titles and cron descriptions, which the review shows, and keep the `hints`
  accurate.
- Say which Ryot version each archive was built for.
- List any settings the plugin asks for at install time, such as API keys.

Ryot does not sign archives or verify publishers. Your package ID is a label, not proof of identity.

People who install your plugin update it with your later archives. While it is under a publisher
other than theirs, their agents can read its source but not change it. To add to it, they build a
plugin that [depends on it](/plugins/reference/package-layout#dependencies). Your updates never
change that plugin's data. While it depends on yours, an update that removes a client export, an
operation, or an item type its queries browse is refused, so keep those once you have shared them.
Other changes, such as removing a declared query or changing a property's type, can make their
plugin show errors or nothing until they update it.

## Settings people fill in

Two kinds of settings are available:

- **`configSchema`**: settings asked for when someone installs the plugin, such as an API key.
  People change them later under **Configuration** in **Settings → Plugins**. Backend scripts read
  them with `host.getPluginConfig`. Mark keys and passwords with `secret: true`, and the address of
  the person's own server with `format: { kind: "server-url" }` so your scripts may call it (see
  [Network access](/plugins/reference/manifest#network-access)).
- **`userSettingsSchema`**: everyday preferences, such as a default unit, shown under
  **Settings → Plugin preferences**. Screens read them with `usePluginUserSettings`, and backend
  scripts with `host.getUserSettings`.

[Data contracts](/plugins/reference/data-contracts) lists what each kind supports.
