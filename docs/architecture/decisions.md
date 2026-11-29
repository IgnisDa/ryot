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
