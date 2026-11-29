# Architecture decisions

## ADR 001. Definition snapshots own the source conversion

**Context.** The definition repository and shared definition model both converted a snapshot's
lookup records into source arrays. Plugin ingestion reads the kernel baseline through the
repository. Backup restore and installation validation already call the shared conversion.

**Decision.** Keep the row-to-snapshot step in the repository and call
`definitionSourceFromSnapshot` for conversion. Changing the shared model now requires editing one
conversion. The existing repository, ingestion, and restore tests cover the consuming paths.

**Alternatives considered.** Keeping the duplicate allowed the representations to drift.
Returning a snapshot from the repository would change the callers' contract and spread the
conversion.

## ADR 002. Bundle the shared CSV import parser

**Context.** Media and Fitness used identical parsers. The SDK's Papa Parse subpath is also a
trusted runtime import embedded in installed archive metadata.

**Decision.** Put `parseCsvText` on the compiler-bundled backend SDK CSV subpath. Keep Papa Parse's
existing runtime module and named export. Plugin-specific aliases, required fields, and value
conversion belong with their sources. The SDK test covers line endings, trimming, delimiter
handling, headers, and empty input. The compiler test checks the emitted runtime imports and
capabilities.

**Alternatives considered.** Exporting the helper directly from the Papa Parse runtime module
would make newly compiled scripts require an extra export. Letting either plugin own the parser
would give the other an unnecessary domain dependency. A new package would add a workspace
boundary around one operation.

## ADR 003. Integration readiness owns its query

**Context.** Imports owned the shared readiness presentation and also queried integration
providers. Integrations depended on that presentation, creating a bidirectional feature edge.

**Decision.** Integration screens call a component in Integrations that evaluates provider
readiness. The Imports module hosts the shared readiness state and retry presentation, alongside
the existing shared run report. A production import restriction forbids an Imports-to-Integrations
edge. It applies to both the client alias and relative paths.

**Alternatives considered.** A shared ingestion feature could own readiness and reporting but would
require migrating flows and splitting import-specific messages and models. Giving the presentation
two provider dependencies would keep both features coupled. Moving the integration query to its
actual owner removes the reverse edge with two callers migrated.

## ADR 004. Run source contract checks in CI

**Context.** The root check ran boundary fixtures, custom lint tests, and preview-source tests.
The reusable validation workflow checked catalog references and exercised images, which left those
fixtures and client lint outside its source validation.

**Decision.** Use one `check:tooling` script from the root check and the existing catalog validation
job. Run the client package check in the same job. The image candidate depends on source
validation. Docker and Kubernetes checks retain their existing environment and scope.

**Alternatives considered.** Copying the Node test command into the workflow would create a second
test inventory. Running the entire root check on the source runner would bring native sandbox and
unrelated application work into that job.

## ADR 005. Compose egress transport with validated settings

**Context.** AppConfig validates outbound allowlists using the address policy. The egress
transport layer looked up AppConfig through a reverse feature edge.

**Decision.** The egress layer receives validated networks and the resolver service. The platform
HTTP layer binds those inputs for both production users. AppConfig still validates the same
allowlist at startup.

**Alternatives considered.** Moving address validation into configuration would separate it from
the rules shared with runtime classification. A new configuration service would introduce
another authority for one validated setting.

## ADR 006. Enforce test doubles independently of import zones

**Context.** Oxlint replaces the options of `no-restricted-imports` for an override. The backend
platform and several plugin zones supplied local options, which removed restrictions on imports
of test doubles in those files.

**Decision.** Check test doubles and fake timers from Bun and Effect test entrypoints through a
dedicated Ryot rule. Check named and namespace imports and re-exports. Keep path ownership
restrictions in `no-restricted-imports`.

**Alternatives considered.** Copying the global restrictions into every zone would make a test
policy change require edits to all architecture overrides.

## ADR 007. Keep Metron date coercion with its source adapter

**Context.** Comic issue and creator metadata derived the UTC year with identical Metron helpers.
The general Media publication-year parser additionally rejects nonpositive years.

**Decision.** Put the existing coercion in the Metron vendor module and route both adapters through
it. Preserve source-specific behavior. The comic search test covers an offset that crosses a UTC
year boundary, and the creator search test covers the existing birth-year projection.

**Alternatives considered.** Reusing the generic publication-year parser would change an input
case. Keeping provider-local copies would let the same Metron date produce different metadata.

## ADR 008. Keep one active backend per database

The backend holds a PostgreSQL advisory lock for ownership. Migration, job dispatch, and lifecycle
recovery all use that deployment contract. Keep it for this effort. Revisit the deployment model
when there is a measured capacity limit or a recovery target that single-process restart cannot
meet. Evaluate active/passive failover for recovery and scope active/active support separately.

## ADR 009. Make build ownership explicit

The root TypeScript solution is a coverage gate for every workspace, including workspaces that
delegate typechecking to the root. The workspace check compares project references with manifests.
Vite uses the client package's TypeScript config so building the client on its own does not require
browser-extension type generation. CI builds the client before the source validation job finishes.

Server tooling owns shipped plugin IDs and resolves their artifacts. Docs declares the server as a
development dependency and uses an explicit tooling export. Production image pruning still follows
the server and client dependencies. Pruning docs includes the server tooling and inventory.

A root build prerequisite would make client builds depend on extension tooling. Removing root
references would weaken coverage. Keeping a relative import from docs into server tooling would
continue to hide the dependency from workspace tooling.

## ADR 010. Share OAuth statuses and catalog invalidation transactions

Hosted OAuth loading and unavailable screens share message IDs and retry behavior. Their route
frames, page titles, and authentication flows stay route-owned.

Installation and user-settings saves share the same transaction and publish user catalog
invalidation inside it. User-settings patches invoked by change sets still use the caller's
transaction. A transaction-wide wrapper for all writes would conceal these different boundaries.

## ADR 011. Compose bootstrap commits and page hosting at their entry points

The plugin bootstrap adapter implements the plugin port through the existing `ChangeSets` service.
Its wiring lives with change-set entry points. This reduces the entity module's composition
responsibilities. Other entity callers still use `ChangeSets`.

The authenticated route mounts the page document provider, host, and route outlet inside the shell
using its children. The shell continues to supply its context and content layout. Moving page
presentation context into a new shared module would widen the change and leave the shell starting
the page host.
