# Architecture task pool

Tasks advance when their callers and verification are known. The decision log holds options and
chosen ownership for completed changes. The initial source scan found 14 clusters of identical
function bodies over 140 characters after whitespace normalization. It also flagged similarly named
helpers for manual comparison.

## Completed

- **Domain model.** Snapshot-to-source conversion was duplicated in the definition model and
  repository. Migrated to the existing definition model. See ADR 001.
- **Shared infrastructure.** Media and Fitness carried the same CSV parsing policy. Migrated both
  plugins to the bundled SDK helper. See ADR 002.
- **UI and state flow.** Imports and Integrations formed a dependency cycle at the feature boundary.
  Migrated query ownership and guarded the cleared edge. See ADR 003.
- **CI and tests.** Shared architecture fixtures and kernel client lint were outside source
  validation in CI. Wired them into the reusable workflow. See ADR 004.
- **Test doubles.** Moved the toolchain restriction to a dedicated rule so import-zone
  overrides no longer mask it. See ADR 006.
- **Egress configuration.** AppConfig and outbound HTTP now meet in the HTTP composition layer.
  See ADR 005.
- **Metron date coercion.** Comic issue and creator adapters share the vendor's UTC-year parser.
  See ADR 007.

## Investigate

- **Module boundaries.** Docs tooling reaches into server tooling via a relative cross-workspace
  import. Identify the supported build entry for shipped plugin metadata. Evaluate a tooling export
  against Turbo build graph and Docker pruning before moving it.
- **UI and design system.** Media flat, creator, group, and episodic descriptors have identical
  rendering bodies in some slots. OAuth login and two-factor have identical pending and unavailable
  bodies. Resolve caller intent and copy/accessibility ownership before consolidating. Keep
  descriptor-specific geometry and behavior separate.
- **Client navigation.** Plugin index and splat routes have identical React bodies but distinct
  loaders and generated identities. Confirm path decoding, reload behavior, and trailing slash
  semantics before extracting shared route preparation.
- **Business rules.** Media's relationship-slug helper and backend slug helper have the same code.
  Backend SQL computes a related normalization. Check identity and collation contracts first.
  Changes to these persisted identifiers may require migration.
- **API contracts.** Host/iframe message decode and API response decode contain similarly named
  helpers. Review validation, direction, trust, and failure types together. Keep independently
  enforced boundary checks where applicable.
- **Data access.** The backend feature SCC includes write, query, and lifecycle features. Trace the
  concrete edges near `ChangeSets` first. Compare port ownership with the write-pipeline README.
  Establish durable replay and transaction baselines before edits.
- **Configuration and deployment.** Kernel config drives generated docs. Deploy YAML and container
  environments repeat key names. Compare values and defaults in a runtime matrix before discussing
  generation. Website's environment belongs to its independent deployment.
- **Error, retry, and logging.** Feature-local retries coexist with job retries, sandbox restarts,
  client reconnect, and webhook retries. Compare retry identities and terminal semantics at
  boundaries. Merge only policies with the same owner, operation, and recovery guarantees.
- **Permissions.** Client affordances, plugin capability allowlists, and server enforcement each
  express roles. Verify that each check uses the canonical authority for its layer. Preserve server
  checks and read-only frame restrictions.
- **Naming and build.** TS project references, workspace manifests, and task graphs have overlapping
  lists. Establish which projects need solution references versus package-local checks before adding
  a workspace coverage rule.
- **Plugin transactions.** Installation writes and user-setting writes use the same transaction
  wrapper to publish catalog invalidation. Compare all commit paths and rollback tests before
  choosing an owner for that wrapper.
- **Ordering.** Definitions and saved-view repositories implement the same null-aware text order.
  Check placement, pagination cursor identity, and the database's comparison behavior first.
- **Historical image migration.** Person/company and group bootstrap SQL repeat image extraction.
  Consolidation needs restored legacy dump validation and evidence that both migration phases apply
  the same coercion rules.
- **Clean checkout build order.** The root TypeScript solution makes the client build read the
  extension's generated WXT tsconfig. Generating the extension types first unblocks a clean build.
  Decide which workspaces need solution references before changing the task graph.

## Pending confirmation

- **Major design.** Flattening the large client and backend feature SCCs would change several public
  interfaces at once. Pending architectural confirmation. Continue with individual traceable
  dependency inversions.
- **Major design.** Multi-process backend ownership and changes to installed archive, backup, or
  auth contracts. Pending product and migration confirmation. Existing deployment and compatibility
  guarantees govern current work.
