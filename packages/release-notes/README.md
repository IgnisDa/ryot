# Release notes

The release-note model shared by the release tooling. [`.changes/README.md`](../../.changes/README.md)
describes fragments for authors, and [releasing](../../tooling/repository/release/README.md) the release process.

- `fragment` parses one fragment (front matter and Markdown text), defaulting `audience` to `users`.
  Fragment and introduction text has no headings and links only with full URLs.
- `release` parses a set of fragments or a `releases/<version>/` directory (`_release.md` holds the
  date and introduction) and renders release notes. Entries needing an upgrade action come first,
  then entries for developers, then the rest by kind. Each entry lists its advisory and credits.
  The GitHub release uses level-two section headings; the docs changelog nests them under versions.
- `sections` groups entries into the sections every rendering uses, in order. `inAppRelease` shapes a
  release for the in-app "What's new": its introduction and only its `users` entries, each rendered
  with its advisory and credits. Those entries reach the client as English Markdown, the one
  exception to the rule that user-facing text crosses boundaries as a `Message`: notes are written
  once per release and not translated, like the documentation. Section headings are kernel messages.
- `version` works out, for release tags read with `parseVersion` from
  `@ryot-io/contract/modules/system/version`, the bump a set of fragments needs and whether a version
  follows the previous release, and decides which moving pointers (Docker `latest` and
  `v<major>`, npm `latest`) a release may update.
