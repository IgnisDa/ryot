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

- **Build and tooling ownership.** Root references cover all TypeScript workspaces and tooling checks
  enforce that inventory. The client selects its own TypeScript config. Docs depends on the server's
  shipped-plugin tooling export. See ADR 009.
- **Hosted OAuth states.** Login and two-factor use the same pending and unavailable components. See
  ADR 010.
- **Plugin catalog writes.** Installation and settings saves share the user invalidation transaction.
  See ADR 010.
- **Composition boundaries.** Changes hosts plugin entity bootstrap wiring. The authenticated route
  supplies the page host to the shell, and lint protects the shell dependency edge. See ADR 011.
- **Deployment scope.** One active backend process owns each database. See ADR 008.

## Investigate

- **UI and design system.** Media flat, creator, group, and episodic descriptors have identical
  rendering bodies in some slots. Resolve caller intent and copy/accessibility ownership before
  consolidating, with descriptor-specific geometry and behavior preserved.
- **Client navigation.** Plugin index and splat routes have identical React bodies but distinct
  loaders and generated identities. Confirm path decoding, reload behavior, and trailing slash
  semantics before extracting shared route preparation.
- **Business rules.** Media's relationship-slug helper and backend slug helper have the same code.
  Backend SQL computes a related normalization. Check identity and collation contracts first.
  Changes to these persisted identifiers may require migration.
- **API contracts.** Host and iframe message decoders already share the wire schema. The host
  validates outgoing replies, and the iframe validates received messages before dispatch. Leave
  both checks in place. Review other API response decoders with their transport and failure types.
- **Data access.** The backend feature SCC includes write, query, and lifecycle features. Trace the
  remaining caller edges near `ChangeSets`. Plugin bootstrap composition now belongs to changes.
  Compare port ownership with the write-pipeline README.
  Establish durable replay and transaction baselines before edits.
- **Configuration and deployment.** Kernel config drives generated docs. Deploy YAML and container
  environments repeat key names. Compare values and defaults in a runtime matrix before discussing
  generation. Website's environment belongs to its independent deployment.
- **Error, retry, and logging.** Feature-local retries coexist with job retries, sandbox restarts,
  client reconnect, and webhook retries. The notification retry covers outcome persistence after
  delivery. Keep that scope to avoid resending a message whose delivery status is unknown. Compare
  the remaining retry identities and terminal semantics before any consolidation.
- **Permissions.** Client affordances, plugin capability allowlists, and server enforcement each
  express roles. Verify that each check uses the canonical authority for its layer. Preserve server
  checks and read-only frame restrictions.
- **Ordering.** Definitions and saved-view repositories implement the same null-aware text order.
  Check placement, pagination cursor identity, and the database's comparison behavior first.
- **Historical image migration.** Person/company and group bootstrap SQL repeat image extraction.
  Metadata migration assigns a cover purpose and person/company migration omits it. Any future
  consolidation needs an explicit mapping for that distinction and restored legacy dump validation.

## Pending confirmation

- **Major design.** Flattening the large client and backend feature SCCs would change several public
  interfaces at once. Pending architectural confirmation. Continue with individual traceable
  dependency inversions.
- **Compatibility contracts.** Changes to installed archive, backup, or auth contracts require a
  concrete product requirement and a migration plan.
