# Architecture Governance

Records for the incremental entropy-reduction programme on the `architecture-governance` branch.

- [progress.md](progress.md): one entry per completed batch, with scope, verification, and outcome.
- [decisions.md](decisions.md): architecture decision records for standards adopted along the way.
- [tasks.md](tasks.md): the optimization task pool, including items pending product or architecture confirmation.

## Method

Each batch scans for one class of entropy, migrates every caller to the canonical implementation,
deletes the replaced code, verifies with the affected package checks and tests, and, where the rule
is mechanical, adds or tightens a CI gate so the class cannot return.

Scanners used for discovery live in CI when they become gates (`ci/duplicate-functions.ts`,
`ci/unused-exports.ts`); one-off scans are not committed.
