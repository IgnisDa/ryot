# Implementing a personal Ryot

**Start with [U1, the upgrade baseline](implementation/upgrade.md#u1-account-for-the-source-records).
Then put Log weight on a phone.** The first change establishes what a real upgrade must
preserve. The next three changes prove that one small piece of Fitness can work anywhere
in Ryot. Try that shortcut in daily use before replacing the rest of navigation.

This is the proposed order for one maintainer. All work below is **planned**. The
[product specification](specification.md) defines the experience, the [architecture](target-architecture.md)
defines ownership and the [investigation](tracker-definitions.md) records what has actually
been tested. The starting checkout is `447834ed10`.

## Working order

Each row ends with something you can check. The linked notes break the work into
independently reviewable changes. A change can take several commits. Finish one row
before expanding it to more examples.

**First session.** Use the existing four-account episode fixture. Compare the original
records with the events, deferred work and warnings after a clean run and a restart.
The most useful assertion is that one dropped viewing can keep its status and lose its
episode detail. The report must account for both facts without counting that viewing twice.

| Order | Changes | Observable result |
| --- | --- | --- |
| 1 | [U1 · Establish the upgrade baseline](implementation/upgrade.md#u1-account-for-the-source-records) | An interrupted migration accounts for the same source records as a clean run. Missing, duplicated and partially transferred data are distinguishable. |
| 2 | [W1–W3 · Log weight from Home](implementation/weight-shortcut.md) | A single field saves through Fitness. A lost response, a second device and undo leave exactly one reading. The full measurement form still works. |
| 3 | [U2 · Follow deferred records](implementation/upgrade.md#u2-follow-one-episode-to-its-final-outcome) | A person can see whether an unmatched episode eventually transferred and what to do if it did not. |
| 4 | [A1–A3 · Make the application the front door](implementation/application.md) and [U3 · Preserve choices](implementation/upgrade.md#u3-translate-choices-before-retiring-the-old-mapping) | One Home works with four interests or none. Hiding a destination leaves imports running. Manual edits and agent proposals agree. |
| 5 | [D1–D3 · Build the restaurant diary](implementation/diary.md) | Ryo and MCP can create and revise the same private diary. A person can log and edit visits without AI. |
| 6 | [H1–H3 · Extend existing history](implementation/history.md) | One viewing keeps its companion through a correction, merge, reimport and restore. A dated answer across Books and Workouts links to its evidence. |
| 7 | [U4 · Rehearse release and recovery](implementation/upgrade.md#u4-rehearse-the-real-upgrade-and-recovery) | An operator can explain the upgrade, recover from failure and show each person what happened to their own data. |

**Useful stopping points.** After W3, use the shortcut without committing to a navigation
rewrite. After A3, use one personal application over shipped features. After D3, try a
second real tracker by reusing the diary building blocks. These are points to assess the
design. The [v11 acceptance cases](#release-evidence) still apply at release.

### Dependencies that affect the order

- U1 precedes changes to stored data. U2 can proceed independently of the shortcut. Keep
  U3 and the switch to application navigation together so an upgrade never loses its
  source choices. Repeat the baseline whenever a mapping changes.
- W1 proves the operation can run outside a prepared plugin page. W2 establishes the
  account and application boundary. W3 connects the two. A3 exposes the same checked
  edits to agents. D3 extends them to definitions and forms.
- D1 reuses the application transaction and authorization rules. D2 adds writes and
  recovery before D3 exposes creation. H1 can start earlier if a plugin change touches
  recorded history. **Block any destructive schema change until H1 protects those facts.**
  H2 needs both H1 and the field model from D1. H3 can use recorded domain history
  independently of the diary UI.
- Every change that introduces persisted data defines its export, restore, account
  deletion and access rules. Include the corresponding archive work before enabling
  writes. Keep device drafts, pending requests and credentials out of account exports.
  U4 exercises those pieces together.

## Naming and removal

Use the [agreed names](terminology.md#code-changes-at-implementation-time) in new design
work. Keep mechanical changes reviewable separately from behavior.

| When | Work and proof |
| --- | --- |
| After W3, before broadening the API | Rename `AppContract` and `AppGroups` to `RyotHttpApi` and `RyotHttpApiGroups`. Compare the HTTP operations and payloads before and after. |
| Before D1 | Rename `AppSchema` and `AuthoredAppSchema` to `PropertySchema` and `AuthoredPropertySchema` with their helpers, authoring exports and examples. Rebuild shipped plugins and a private tracker. Give a precise repair for an obsolete private import. |
| After A2 removes navigation workspaces | Rename the plugin workspace code and tables to drafts in an isolated change. Inventory persisted jobs, queries, archive names and generated templates. Verify restore with both an active build and a newer draft. |

Change serialized names only where the underlying contract changes. Follow the
[archive rules](../../../kernel/backend/src/modules/backups/README.md#releases-and-upgrades).
Retire obsolete paths with their replacement. Keep saved queries and collection membership
as useful data. Remove the requirement to navigate by their implementation type.

## Release evidence

Use the same small set of accounts throughout. Run failure cases alongside the successful
path. The tests below belong in the owning changes, with a final rehearsal on a single build.

| Product case | Where to prove it | Failure that blocks release |
| --- | --- | --- |
| Upgrade, restart and continue logging | U1–U4 | An unexplained record difference, changed unit, lost explicit preference or another person's result in the report |
| Start with shipped defaults, selected interests or nothing | A1–A2 | A hidden tracker still fills ordinary search, or hiding it stops execution |
| Change a built-in action | W1–W3 | A duplicate after retry, a changed full form, or a second arrangement affected by the first |
| Review and undo a change | W2, A3, D3 | A different edit uses the same approval, a stale device overwrites newer choices or undo erases a fact |
| Create a tracker with either agent | D1–D3 | A source edit is needed for the last-order hint, or daily use needs AI |
| Correct and recover a private fact | D2, H1–H2 | An answer moves, disappears or becomes visible to an older grant or publication |
| Ask across trackers | H3 | The answer silently omits a page, uses the wrong calendar or cannot show its evidence |
| Recover from a failed screen or update | W3, D3, H1 | A broken screen prevents access to unrelated work, recorded history or export |

For UI work, check the [interface standard](specification.md#interface-standard) on a
phone and a larger screen. Use the actual task, a keyboard, long translated labels,
reduced motion and an interrupted save. Keep the ordinary path free of installation and
schema terminology. Record the before and after behavior in the change that introduces it.

For implementation, use focused package checks before tests, root Turbo filters and only
the [affected end-to-end files](../../../e2e/README.md#commands). For example, the first
test-only server change uses `bun turbo --filter=@ryot-io/server check` and
`bun turbo --filter=@ryot-io/server test:integration`. Follow the repository workflow
for final validation and release notes. A passing package suite cannot establish that a
particular legacy dump migrated correctly.

## Scope boundary

Ship one application. Exercise a second arrangement only in tests. Leave the switcher,
template distribution, arbitrary new automation, reminder delivery for personal rules,
automatic conflict merging, selective undo and complete offline use for later. Keep the
existing plugin build path for genuinely custom code. None of these stages needs a
parallel application, a new model provider or a new plugin per person.
