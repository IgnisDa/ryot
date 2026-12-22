---
name: release
description: Prepares a Ryot release - moves the release-note fragments into releases/, reviews them as a set, writes the introduction, and opens the release pull request. Use when asked to cut, prepare, or ship a release. Never tags, merges, or publishes.
---

# Release

[Releasing](../../../tooling/repository/release/README.md) describes the mechanics and the release run. This skill is the judgment around them. Merging the release pull request tags the release and publishes it, so the maintainer's merge is the approval: never push tags, merge, or publish advisories yourself.

## Steps

1. Branch from the latest `main`, or from the `release/v<major>[.<minor>]` branch for a fix to an older line. Before moving anything, map each fragment to the pull request that added it with `git log --diff-filter=A --format='%h %s' -- .changes/<name>.md`.
2. Run `bun tooling/repository/release/prepare.ts`. Ask the maintainer before releasing a different version than it suggests, including a major release with only an introduction.
3. Review the fragments in `releases/<version>/` as a set, reading each one's pull request where it is unclear:
   - Merge fragments that describe one change people would see, keeping every credit. Keep one fragment per advisory.
   - Delete a fragment for something added and removed within the release, and fold a fix for a feature first shipped in this release into that feature's fragment.
   - `breaking` only when an existing setup, data, or API stops working without the reader's action; otherwise `feature` or `fix`.
   - `audience`: `users` entries are the only ones the app shows, so configuration, deployment, and image changes belong to `admins`, and SDK, CLI, HTTP API, and MCP changes to `developers`.
   - Every step a reader must take has `action`, names the exact setting or command, and links the documentation page with its full URL.
   - The wording follows [`.changes/README.md`](../../../.changes/README.md).
   - For each `advisory`, `gh api repos/IgnisDa/ryot/security-advisories/<id>` exists and is a draft, not in triage. Report an affected range the advisory should narrow rather than editing it.
4. Review the introduction that preparation brought into `_release.md` from `.changes/introductions/<version>.md`. If none was drafted, add one only when needed for an upgrade guide, a known issue, or a short summary of a large release. Use no headings and link with full URLs.
5. Run `bun tooling/repository/release/check.ts` and `bun tooling/repository/release/notes.ts v<version>`; fix the fragments until both succeed.
6. Commit as `release: v<version>`, open the pull request with the rendered notes as its body, and hand it to the maintainer.
7. For a release from a maintenance branch, after the maintainer reports it is out, open a pull request that adds its `releases/<version>/` directory to `main`.

Pre-releases need none of this: tell the maintainer to push the `v<version>-<label>` tag.
