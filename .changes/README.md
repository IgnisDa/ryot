# Release-note fragments

Every pull request that changes what Ryot ships adds one Markdown file here per change it makes to
what people see or must do. A release collects the fragments into its notes, so this text is what
users, administrators and plugin developers read. A pull request that changes nothing they would
notice, such as a refactor, test or documentation change, carries the `no-release-note` label
instead. The `Release Note` workflow enforces one or the other; run
`bun tooling/repository/release/release-note.ts origin/main`, naming the pull request's base branch, to check
before opening it. `bun run check` validates every fragment and introduction. [Releasing](../tooling/repository/release/README.md) describes how fragments become release notes.

To draft a release introduction, write Markdown in `.changes/introductions/<version>.md`, such as
`.changes/introductions/11.0.0.md`. Omit front matter and headings, and use full URLs for links.
Release preparation adds the date and moves the matching introduction into `_release.md`.
GitHub and the docs show the introduction and every fragment. **What's new** shows the
introduction and `users` fragments except those marked `action: before-upgrade`.

Name the file after the change in kebab case, for example `.changes/share-collections.md`:

```md
---
kind: security
audience: admins
action: after-upgrade
advisory: GHSA-h7f3-wvfx-9r6g
credits: [dquangpt]
---

Uploads used by imports now require a session and are deleted once the import has run.
```

| Field      | Required | Values                                                                                                                                                                                                                                    |
| ---------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`     | Yes      | `breaking` (needs a major release), `security`, `deprecation` (something will be removed or become required later), `feature` (new or improved behavior), `fix`                                                                         |
| `audience` | No       | `users` (default), `admins` for people who run an instance (configuration, deployment, images, the Helm chart), `developers` for people building on Ryot (plugin SDKs and CLI, the HTTP API, MCP)                                       |
| `action`   | No       | `before-upgrade` or `after-upgrade` when the reader must do something, such as set an environment variable, take a backup, run a job, or reinstall the app                                                                              |
| `advisory` | No       | The `GHSA-…` identifier of the repository security advisory, only on `security` notes                                                                                                                                                    |
| `credits`  | No       | GitHub usernames, without `@`, of the people who reported or contributed the change                                                                                                                                                       |

Write the text for the reader, not the code:

- Say what changed for them in one or two sentences, and what they must do if `action` is set.
  Text besides code and links is limited to 500 characters.
  Name configuration, commands and API fields exactly, and link the documentation page that covers
  them with its full URL, such as `https://docs.ryot.io/self-hosting/configuration`, because the
  notes also appear on GitHub.
- Write about one change. Edit the existing fragment when a later pull request changes the same
  unreleased change.
- Leave out pull request and issue numbers or links, commit hashes, `@` mentions, internal names
  and advisory links; the release adds advisory links and `credits`, and links the full diff.
  `bun run check` rejects all of these except internal names.
- Mark paid features with `[PRO]` and unfinished ones with `[BETA]`. Images are allowed. Headings
  are not, because the release notes group fragments under their own headings.
