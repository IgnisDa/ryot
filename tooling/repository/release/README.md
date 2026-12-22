# Releasing

Release notes are assembled from the fragments pull requests add to `.changes/` (see its
[README](../../../.changes/README.md)). Every release, patch releases included, gets its own GitHub
release with its own notes. Agents cut releases with the
[`release` skill](../../../.agents/skills/release/SKILL.md).

## Cutting a release

1. On a branch from `main`, or from a `release/v<major>[.<minor>]` maintenance branch, run
   `bun tooling/repository/release/prepare.ts`. It suggests the next version from the previous release tag and the
   fragments (`breaking` needs a major release, `feature` a minor one, anything else a patch), or
   takes the version as its argument, which a release with only an introduction, such as a
   rewrite's major release, needs. It moves every fragment into `releases/<version>/`, writes
   `_release.md` with today's date and the text of `.changes/introductions/<version>.md` if present,
   and stages both folders. It removes only the matching draft. Drafts don't affect the version bump.
2. Review the introduction in `_release.md` or add one if needed, such as a pointer to the upgrade
   guide for a major release, a known issue, or a summary. Edit the fragments
   in place to polish their wording. Preview the notes with `bun tooling/repository/release/notes.ts v<version>`.
3. Commit and open a pull request. The `Release Tag` workflow checks the notes on the pull request;
   merging it is the approval. On the merged commit, the workflow tags `v<version>`, which starts
   the release run.
4. For a release from a maintenance branch, add its `releases/<version>/` directory to `main` in a
   pull request. The docs changelog page is generated from `releases/` on the newest release, so it
   lists only what `main` has.

Pre-release tags such as `v11.1.0-beta.1` need no preparation, and an administrator pushes them by
hand. Their notes list the fragments still in `.changes/`, which stay there for the stable release.

## Tagging and advisories

`release-tag.yml` runs `untagged.ts`, which finds the one directory in `releases/` without a tag;
more than one fails the run. It checks that release with `notes.ts` and, on a push to `main` or a
maintenance branch, creates the tag with the `RELEASE_TOKEN` secret. The **Release Tags** ruleset
lets only administrators create `v*` tags, and tags the workflow's own token creates start no
workflows, so the secret is a fine-grained personal access token of an administrator for this
repository with **Contents** and **Repository security advisories** read and write access.

After the GitHub release exists, `publish-advisories` runs `advisories.ts`. For every `advisory`
in the release's fragments that is not yet published, it fills in an empty affected range as
`< <version>` and empty patched versions as `<version>`, then publishes the advisory. Write the
affected range on the advisory beforehand when it is narrower. An advisory fixed on several release
lines is published with the first, and the others need its versions edited by hand.

## What the release run checks and publishes

`prepare-release-artifacts` in `.github/workflows/main.yml` runs `notes.ts` for the tag before anything
is published. For a stable tag it fails when `.changes/` still has fragments, when
`releases/<version>/` is missing or invalid, or when the version is not the next major, minor, or
patch release after the previous release tag reachable from the tagged commit, or is smaller than
the fragments need. The rendered notes, followed by a link to the full diff, become the GitHub
release body.

`channel.ts` decides which moving pointers the release may update, so a fix for an older line never
moves them backwards:

| Pointer                                            | Moves when the tag is                                           |
| -------------------------------------------------- | --------------------------------------------------------------- |
| Docker `latest`, GitHub's latest release, the docs | the highest stable version                                      |
| Docker `v<major>`                                  | the highest stable version of its major                         |
| Docker `v<major>.<minor>`, the full version tag    | any stable version                                              |
| npm `latest`                                       | the highest stable version; otherwise `release-<major>.<minor>` |
| npm `next`                                         | a pre-release                                                   |

The Helm chart is published for every release at its version.

`bun run check` validates every fragment and introduction in `.changes/` and every release in `releases/`.

The server image bundles `releases/` when it is built (see `apps/server/README.md`), so each user
sees the notes for the releases since they last looked in the app's "What's new" dialog, limited to
the `users` entries. **Settings → What's new** lists every release the image bundles.
