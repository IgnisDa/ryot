# Release notes

The release-note model shared by the release tooling. [`.changes/README.md`](../../.changes/README.md)
describes fragments for authors, and [releasing](../../ci/release/README.md) the release process.

- `fragment` parses one fragment (front matter and Markdown text), defaulting `audience` to `users`.
- `release` parses a set of fragments or a `releases/<version>/` directory (`_release.md` holds the
  date and introduction) and renders release notes. Entries needing an upgrade action come first,
  then entries for developers, then the rest by kind. Each entry lists its advisory and credits.
- `version` parses release tags, works out the bump a set of fragments needs and whether a version
  follows the previous release, and decides which moving pointers (Docker `latest` and
  `v<major>`, npm `latest`) a release may update.
