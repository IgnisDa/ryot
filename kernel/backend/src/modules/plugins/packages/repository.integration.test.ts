import { describe, expect } from "bun:test";

import { UserId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	clientDeclarationHash,
} from "@ryot-io/plugin-client-contract";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { it, layer } from "@voila.dev/effect-bun-test";
import { and, eq, sql } from "drizzle-orm";
import { DateTime, Effect, Result, Struct } from "effect";

import {
	clientArtifactMatches,
	ClientArtifactsRepository,
} from "#modules/pages/bundles/repository";
import { recordedAsBuilt } from "#modules/plugins/source.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { seedPluginRevision } from "#testing/plugin-revision";

import { PluginRuntimeResolver } from "../catalog/runtime-resolver";
import { PluginInstallationRepository } from "../installations/repository";
import { fixtureClientArtifact, fixturePluginSource, withCatalogs } from "../source.test-support";
import { pluginContentHash } from "./pipeline";
import { PluginRepository } from "./repository";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "./revision.test-support";
import { PluginRevisionIncompatibleError } from "./validation";

const owner = UserId.make("owner");
const expired = new Date(0);
const cleanupNow = new Date("2026-09-16T00:00:00Z");
const unexpired = new Date("2026-09-17T00:00:00Z");
const cleanupInput = { limit: 500, now: cleanupNow };

it("matches immutable client artifacts by exact bytes", () => {
	const metadata = {
		imports: [],
		hash: "artifact",
		format: CLIENT_ARTIFACT_FORMAT,
		apiVersion: CLIENT_API_VERSION,
		compilerVersion: CLIENT_COMPILER_VERSION,
		bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
		packageId: fixtureManifest().metadata.packageId,
		clientDeclarationHash: clientDeclarationHash({ homeView: null }),
	};
	const artifact = {
		...metadata,
		files: [
			{
				name: "asset.bin",
				staticImports: [],
				contents: new Uint8Array([0, 255, 1]),
				contentType: "application/octet-stream",
			},
		],
	};
	const files = [
		{
			name: "asset.bin",
			staticImports: [],
			artifactHash: metadata.hash,
			contents: Buffer.from([0, 255, 1]),
			contentType: "application/octet-stream",
		},
	];
	const storedMetadata = { ...metadata, pageDeclarationHash: null };
	const file = artifact.files[0];
	assert(file);
	expect(clientArtifactMatches(artifact, storedMetadata, files)).toBe(true);
	expect(
		clientArtifactMatches(
			{ ...artifact, files: [{ ...file, contents: new Uint8Array([0, 254, 1]) }] },
			storedMetadata,
			files,
		),
	).toBe(false);
});

describe("plugin repository revisions", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"keeps same-name packages independent and retains local identity across metadata renames",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const first = revisionPackage("shared", "v1");
					const second = revisionPackage("shared", "v1");
					const ids = yield* session.transaction(
						Effect.gen(function* () {
							yield* repository.lockIngestion();
							return yield* Effect.forEach([first, second], (plugin) =>
								repository.persist(plugin, { ownerId: null, scope: "system" }),
							);
						}),
					);
					const [firstId, secondId] = ids;
					assert(firstId);
					assert(secondId);
					expect(firstId).not.toBe(secondId);
					const renamed = {
						...first,
						contentHash: "renamed-content",
						manifest: {
							...first.manifest,
							metadata: { ...first.manifest.metadata, name: { key: "test.renamed" } },
						},
					};
					expect(
						yield* session.transaction(
							repository.persist(recordedAsBuilt(renamed), {
								ownerId: null,
								scope: "system",
								pluginId: firstId,
							}),
						),
					).toBe(firstId);
					expect(
						(yield* repository.findActiveSystemPluginById(firstId))?.manifest.metadata.name,
					).toEqual({ key: "test.renamed" });
					expect(
						(yield* repository.findActiveSystemPluginById(secondId))?.manifest.metadata.name,
					).toEqual({ key: "test.fixture" });
					const revisions = yield* session.run((db) =>
						db
							.select({
								version: tables.pluginRevision.version,
								contentHash: tables.pluginRevision.contentHash,
							})
							.from(tables.pluginRevision)
							.where(eq(tables.pluginRevision.pluginId, firstId)),
					);
					expect(revisions.map(({ version }) => version)).toEqual(["v1", "v1"]);
					expect(revisions.map(({ contentHash }) => contentHash).sort()).toEqual(
						[first.contentHash, "renamed-content"].sort(),
					);
				}),
			testTimeout,
		);
		test.effect(
			"rejects an explicit update claiming a different package UUID",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const first = revisionPackage("identity-target");
					const pluginId = yield* session.transaction(
						repository.persist(first, { ownerId: null, scope: "system" }),
					);
					const claim = revisionPackage("identity-target", "v2");
					const result = yield* Effect.result(
						session.transaction(
							repository.persist(claim, { pluginId, ownerId: null, scope: "system" }),
						),
					);
					expect(Result.isFailure(result)).toBe(true);
					expect(
						(yield* repository.findActiveSystemPluginById(pluginId))?.manifest.metadata.packageId,
					).toBe(first.manifest.metadata.packageId);
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"rotates activation on reinstall and finds an uninstalled activation until then",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const installations = yield* PluginInstallationRepository;
					const pluginPackage = revisionPackage("retry-identity", "v1");
					const identity = { ownerId: null, scope: "system" } satisfies Parameters<
						PluginRepository["Service"]["persist"]
					>[1];
					const id = yield* session.transaction(repository.persist(pluginPackage, identity));
					const first = yield* repository.findActiveSystemPluginById(id);
					assert(first);
					expect(yield* repository.findUninstalledActivation(first.activationId)).toBeNull();
					yield* session.transaction(repository.deactivate(id));
					expect(yield* repository.findUninstalledActivation(first.activationId)).toEqual({
						pluginId: id,
						ownerId: null,
						installationId: null,
					});
					expect(yield* session.transaction(repository.persist(pluginPackage, identity))).toBe(id);
					const replacement = yield* repository.findActiveSystemPluginById(id);
					assert(replacement);
					expect(replacement.activationId).not.toBe(first.activationId);
					expect(yield* repository.findUninstalledActivation(first.activationId)).toBeNull();
					const installation = yield* installations.upsertState({
						config: {},
						pluginId: id,
						sortOrder: 0,
						userId: owner,
						isHidden: false,
						health: "installing",
					});
					assert(installation);
					expect(
						yield* session.transaction(
							installations.updateHealthForActivation({
								userId: owner,
								health: "failed",
								id: installation.id,
								healthReason: "stale",
								activationId: first.activationId,
							}),
						),
					).toBe(false);
					expect((yield* installations.findById(installation.id))?.health).toBe("installing");
					expect(
						yield* session.transaction(
							installations.updateHealthForActivation({
								userId: owner,
								health: "ready",
								healthReason: null,
								id: installation.id,
								activationId: replacement.activationId,
							}),
						),
					).toBe(true);
				}),
			testTimeout,
		);
		test.effect(
			"retains and exports a precompiled client artifact for the active package",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const artifacts = yield* ClientArtifactsRepository;
					const base = fixtureManifest();
					const manifest = {
						...base,
						client: {
							homeView: null,
							exports: {
								card: {
									entry: "client/index.ts",
									kind: "component" as const,
									automaticEntityPresentations: false,
								},
							},
						},
					};
					const compiledClient = fixtureClientArtifact(
						manifest.metadata.packageId,
						manifest.client,
					);
					const entry = manifest.scripts[0]?.entry;
					assert(entry);
					const javascript = "export {};";
					const scripts = manifest.scripts.map((script) => {
						const { entry: scriptEntry, ...metadata } = script;
						return {
							metadata,
							slug: script.slug,
							name: script.name,
							compiledFormat: 1,
							entry: scriptEntry,
							compiledCode: javascript,
							contentHash: sha256Hex(javascript),
						};
					});
					const plugin = {
						scripts,
						manifest,
						compiledClient,
						source: fixturePluginSource,
						contentHash: pluginContentHash(
							fixturePluginSource.hash,
							manifest,
							manifestCatalogs(manifest),
							scripts,
							compiledClient,
						),
					};
					const pluginId = yield* session.transaction(
						repository.persist(recordedAsBuilt(withCatalogs(plugin)), {
							scope: "user",
							ownerId: owner,
						}),
					);
					yield* session.run((db) =>
						db
							.insert(tables.clientArtifact)
							.values({
								format: 0,
								hash: "unrelated-artifact",
								apiVersion: CLIENT_API_VERSION,
								compilerVersion: CLIENT_COMPILER_VERSION,
								bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
							}),
					);
					yield* session.run((db) =>
						db
							.insert(tables.clientArtifactFile)
							.values({
								name: "ignored.bin",
								contents: Buffer.from([0]),
								artifactHash: "unrelated-artifact",
								contentType: "application/octet-stream",
							}),
					);

					expect(yield* repository.listCompiledPackageArtifacts(pluginId)).toEqual({
						compiledClient,
						recordedManifest: manifest,
						source: fixturePluginSource,
						catalogs: manifestCatalogs(manifest),
						compiledScripts: [{ entry, javascript }],
					});
					expect(yield* repository.findActiveSource(pluginId)).toEqual(fixturePluginSource);
					const [revision] = yield* session.run((db) =>
						db
							.select({
								id: tables.pluginRevision.id,
								clientArtifactHash: tables.pluginRevision.clientArtifactHash,
							})
							.from(tables.pluginRevision)
							.where(eq(tables.pluginRevision.pluginId, pluginId)),
					);
					assert(revision);
					expect(revision.clientArtifactHash).toBe(compiledClient.hash);
					expect(yield* repository.findRevisionClientArtifact(revision.id)).toEqual(compiledClient);
					expect(
						yield* repository.findClientArtifactForSource({
							pluginId,
							contentHash: plugin.contentHash,
						}),
					).toEqual(compiledClient);
					expect(
						yield* repository.findClientArtifactForSource({
							pluginId,
							contentHash: "missing-source",
						}),
					).toBeNull();
					const artifactFile = compiledClient.files[0];
					assert(artifactFile);
					yield* session.run((db) =>
						db
							.update(tables.clientArtifactFile)
							.set({ contents: Buffer.from([...artifactFile.contents, 0]) })
							.where(
								and(
									eq(tables.clientArtifactFile.artifactHash, compiledClient.hash),
									eq(tables.clientArtifactFile.name, artifactFile.name),
								),
							),
					);
					expect(
						Result.isFailure(
							yield* Effect.result(repository.findRevisionClientArtifact(revision.id)),
						),
					).toBe(true);
					expect(
						Result.isFailure(yield* Effect.result(artifacts.persistClientArtifact(compiledClient))),
					).toBe(true);
					expect(
						Result.isFailure(
							yield* Effect.result(repository.listCompiledPackageArtifacts(pluginId)),
						),
					).toBe(true);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"selects the booted kernel artifact after downgrade and prunes only unpinned old code",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const runtime = yield* PluginRuntimeResolver;
					const first = revisionPackage().scripts[0];
					assert(first);
					const { entry: _entry, ...script } = first;
					const old = { ...script, source: "old" };
					const newer = { ...old, source: "new", compiledCode: "new", contentHash: "new-kernel" };
					expect(yield* runtime.findKernelScript(old.slug)).toBeNull();
					yield* repository.persistKernelScript(old);
					const retained = yield* runtime.findKernelScript(old.slug);
					assert(retained);
					yield* repository.persistKernelScript(newer);
					expect((yield* runtime.findKernelScript(old.slug))?.contentHash).toBe(newer.contentHash);
					const newerRow = yield* runtime.findKernelScript(old.slug);
					assert(newerRow);
					yield* session.run((db) =>
						db
							.insert(tables.automationTrigger)
							.values({
								depth: 0,
								source: "api",
								operation: "emit",
								category: "signal",
								lane: "interactive",
								occurredAt: expired,
								id: "kernel-trigger",
								resourceKind: "signal",
								initiatorKind: "system",
								payloadPrunedAt: expired,
								executionId: "kernel-command",
								rootExecutionId: "kernel-command",
							}),
					);
					yield* session.run((db) =>
						db
							.insert(tables.scriptRun)
							.values({
								id: "kernel-run",
								status: "failed",
								kind: "after-hook",
								scriptSlug: newer.slug,
								artifactsExpireAt: expired,
								triggerId: "kernel-trigger",
								sandboxScriptId: newerRow.id,
								hookSlug: "kernel.notification",
								hookName: "Kernel notification",
								scriptContentHash: newer.contentHash,
							}),
					);
					yield* repository.persistKernelScript(old);
					expect((yield* runtime.findKernelScript(old.slug))?.id).toBe(retained.id);
					expect(
						Result.isFailure(
							yield* Effect.result(
								repository.persistKernelScript({ ...old, compiledCode: "conflicting-code" }),
							),
						),
					).toBe(true);
					expect((yield* runtime.findKernelScript(old.slug))?.id).toBe(retained.id);
					yield* repository.deleteUnreferencedScripts(
						new Set(yield* repository.listPersistedLivenessContentHashes(cleanupNow)),
						cleanupInput,
					);
					expect(yield* session.run((db) => db.select().from(tables.sandboxScript))).toHaveLength(
						2,
					);
					yield* session.run((db) =>
						db
							.update(tables.scriptRun)
							.set({ sandboxScriptId: null })
							.where(eq(tables.scriptRun.id, "kernel-run")),
					);
					yield* repository.deleteUnreferencedScripts(
						new Set(yield* repository.listPersistedLivenessContentHashes(cleanupNow)),
						cleanupInput,
					);
					expect(
						(yield* session.run((db) => db.select().from(tables.sandboxScript))).map(
							({ id }) => id,
						),
					).toEqual([retained.id]);
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"resolves portable provider identity and preserves it across package upgrades",
			() =>
				Effect.gen(function* () {
					const repository = yield* PluginRepository;
					const initialPackage = revisionPackage();
					const installed = yield* installRevisionPackage(initialPackage);
					const before = yield* repository.resolveProviderBySlugs({
						pluginId: installed.pluginId,
						providerSlug: "fixture-provider",
					});
					assert(before);
					yield* installRevisionPackage(
						revisionPackage(
							"fixture",
							"v2",
							"fixture-entity",
							initialPackage.manifest.metadata.packageId,
						),
					);
					expect(
						yield* repository.resolveProviderBySlugs({
							pluginId: installed.pluginId,
							providerSlug: "fixture-provider",
						}),
					).toEqual(before);
					expect(
						yield* repository.resolveProviderBySlugs({
							pluginId: "other-plugin",
							providerSlug: "fixture-provider",
						}),
					).toBeNull();
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"fences entity references by stable plugin ownership rather than a colliding schema slug",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const first = yield* installRevisionPackage(revisionPackage("notes"), owner);
					const other = yield* installRevisionPackage(
						revisionPackage("notes"),
						UserId.make("recipient"),
					);
					yield* session.run((db) =>
						db
							.insert(tables.entity)
							.values({
								userId: owner,
								name: "Owned notes",
								entitySchemaSlug: "notes-entity",
								entitySchemaPluginId: first.pluginId,
							}),
					);
					expect(yield* repository.hasEntityReferences(first.pluginId)).toBe(true);
					expect(yield* repository.hasEntityReferences(other.pluginId)).toBe(false);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"detects provider-backed references even when the entity has another definition owner",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const installed = yield* installRevisionPackage(revisionPackage());
					const provider = yield* repository.resolveProviderBySlugs({
						pluginId: installed.pluginId,
						providerSlug: "fixture-provider",
					});
					assert(provider);
					yield* session.run((db) =>
						db
							.insert(tables.entity)
							.values({
								userId: owner,
								name: "Provider entity",
								providerId: provider.id,
								entitySchemaSlug: "kernel-entity",
							}),
					);
					expect(yield* repository.hasEntityReferences(installed.pluginId)).toBe(true);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"fences integrations on the exact plugin and optional installation",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const first = yield* installRevisionPackage(revisionPackage("notes"), owner);
					const second = yield* installRevisionPackage(
						revisionPackage("notes"),
						UserId.make("recipient"),
					);
					yield* session.run((db) =>
						db
							.insert(tables.integration)
							.values({
								lot: "sink",
								userId: owner,
								providerSpecifics: {},
								provider: "notes-sink",
								clientProviderSpecifics: {},
								webhookToken: crypto.randomUUID(),
								pluginInstallationId: first.installation.id,
								extraSettings: { disableOnContinuousErrors: false },
							}),
					);
					expect(yield* repository.hasIntegrationReferences({ pluginId: first.pluginId })).toBe(
						true,
					);
					expect(yield* repository.hasIntegrationReferences({ pluginId: second.pluginId })).toBe(
						false,
					);
					expect(
						yield* repository.hasIntegrationReferences({
							pluginId: first.pluginId,
							pluginInstallationId: second.installation.id,
						}),
					).toBe(false);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"loads manifests and source-hash entries through the active revision",
			() =>
				Effect.gen(function* () {
					const repository = yield* PluginRepository;
					const first = revisionPackage();
					const installed = yield* installRevisionPackage(first);
					expect(yield* repository.findRevisionClientArtifact(installed.revisionId)).toBeNull();
					expect(
						(yield* repository.findActiveSystemPluginById(installed.pluginId))?.manifest.metadata
							.version,
					).toBe("v1");
					expect(
						(yield* repository.findByContentHash({
							ownerId: null,
							scope: "system",
							contentHash: first.contentHash,
							packageId: first.manifest.metadata.packageId,
						}))?.scripts.map(({ contentHash }) => contentHash),
					).toContain("fixture-provider.search-v1");
					yield* installRevisionPackage(
						revisionPackage("fixture", "v2", "fixture-entity", first.manifest.metadata.packageId),
					);
					expect(
						yield* repository.findByContentHash({
							ownerId: null,
							scope: "system",
							contentHash: first.contentHash,
							packageId: first.manifest.metadata.packageId,
						}),
					).toBeNull();
					expect((yield* repository.listPortablePluginMetadata())[0]?.version).toBe("v2");
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"projects active provider operations without changing retained script rows",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const initialPackage = revisionPackage();
					const first = yield* installRevisionPackage(initialPackage);
					const providerOperations = session.run((db) =>
						db.execute<{ operation: string; providerId: string; optionsSchema: unknown }>(
							sql`select provider_id as "providerId", operation, options_schema as "optionsSchema"
								from user_sandbox_provider_operation where user_id = ${owner} order by provider_id, operation`,
							"objects",
						),
					);
					const old = yield* providerOperations;
					yield* installRevisionPackage(
						revisionPackage(
							"fixture",
							"v2",
							"fixture-entity",
							initialPackage.manifest.metadata.packageId,
						),
					);
					const current = yield* providerOperations;
					expect(current.map(({ providerId }) => providerId)).toEqual(
						old.map(({ providerId }) => providerId),
					);
					expect(current.map(({ operation }) => operation)).toEqual(
						old.map(({ operation }) => operation),
					);
					expect(current.find(({ operation }) => operation === "search")?.optionsSchema).toEqual({
						fields: {},
					});
					expect(
						(yield* session.run((db) =>
							db
								.select()
								.from(tables.sandboxScript)
								.where(eq(tables.sandboxScript.pluginRevisionId, first.revisionId)),
						)).length,
					).toBe(5);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"re-ingests a package whose only change is its stored script metadata",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const current = revisionPackage("reingest");
					const stale = {
						...current,
						scripts: current.scripts.map((script) =>
							script.metadata.kind === "provider"
								? {
										...script,
										metadata: {
											...script.metadata,
											providerOperations: ["details", "search"] as const,
										},
									}
								: script,
						),
					};
					const staleHash = pluginContentHash(
						stale.source.hash,
						stale.manifest,
						stale.catalogs,
						stale.scripts,
					);
					const currentHash = pluginContentHash(
						current.source.hash,
						current.manifest,
						current.catalogs,
						current.scripts,
					);
					expect(currentHash).not.toBe(staleHash);
					const first = yield* installRevisionPackage({ ...stale, contentHash: staleHash });
					const second = yield* installRevisionPackage({ ...current, contentHash: currentHash });
					expect(second.pluginId).toBe(first.pluginId);
					expect(second.revisionId).not.toBe(first.revisionId);
					const stored = yield* session.run((db) =>
						db
							.select({ slug: tables.sandboxScript.slug, metadata: tables.sandboxScript.metadata })
							.from(tables.sandboxScript)
							.where(eq(tables.sandboxScript.pluginRevisionId, second.revisionId)),
					);
					expect(
						Object.fromEntries(
							stored
								.filter(({ metadata }) => metadata.kind === "provider")
								.map(({ slug, metadata }) => [slug, metadata.providerOperations]),
						),
					).toEqual({
						"reingest-provider.search": ["search"],
						"reingest-provider.details": ["details"],
					});
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"enforces one immutable script per revision and slug",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const installed = yield* installRevisionPackage(revisionPackage());
					const [script] = yield* session.run((db) =>
						db
							.select()
							.from(tables.sandboxScript)
							.where(eq(tables.sandboxScript.pluginRevisionId, installed.revisionId))
							.limit(1),
					);
					assert(script);
					const duplicate = yield* Effect.result(
						session.transaction(
							session.run((db) =>
								db
									.insert(tables.sandboxScript)
									.values({ ...script, id: "conflicting-script", contentHash: "different-hash" }),
							),
						),
					);
					expect(Result.isFailure(duplicate)).toBe(true);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"enforces scoped package identity while allowing duplicate metadata",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const packageId = testPluginPackageId();
					yield* session.run((db) =>
						db.insert(tables.plugin).values([
							{ packageId, id: "system", status: "inactive" },
							{ packageId, id: "owner", ownerId: "owner", status: "inactive" },
							{ packageId, id: "recipient", status: "inactive", ownerId: "recipient" },
							{
								ownerId: "owner",
								id: "independent",
								status: "inactive",
								packageId: testPluginPackageId(),
							},
						]),
					);
					for (const duplicate of [
						{ packageId, status: "inactive", id: "second-system" },
						{ packageId, ownerId: "owner", id: "second-owner", status: "inactive" },
					]) {
						const result = yield* Effect.result(
							session.transaction(session.run((db) => db.insert(tables.plugin).values(duplicate))),
						);
						expect(Result.isFailure(result)).toBe(true);
					}
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"deactivates package identity without immediately deleting scripts",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const installed = yield* installRevisionPackage(revisionPackage());
					yield* repository.deactivate(installed.pluginId);
					expect(yield* repository.listActiveSystemPlugins()).toEqual([]);
					expect(yield* session.run((db) => db.select().from(tables.sandboxScript))).toHaveLength(
						5,
					);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"retains a complete old executable revision while a workflow can still call its siblings",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const initialPackage = revisionPackage();
					const first = yield* installRevisionPackage(initialPackage);
					const [root] = yield* session.run((db) =>
						db
							.select()
							.from(tables.sandboxScript)
							.where(
								and(
									eq(tables.sandboxScript.pluginRevisionId, first.revisionId),
									eq(tables.sandboxScript.slug, "fixture.workflow"),
								),
							),
					);
					assert(root);
					yield* session.run((db) =>
						db
							.insert(tables.sandboxWorkflowReference)
							.values({
								scriptId: root.id,
								executionId: "suspended",
								pluginInstallationId: first.installation.id,
							}),
					);
					yield* installRevisionPackage(
						revisionPackage(
							"fixture",
							"v2",
							"fixture-entity",
							initialPackage.manifest.metadata.packageId,
						),
					);
					yield* repository.deleteUnreferencedScripts(new Set(), cleanupInput);
					expect(
						(yield* session.run((db) =>
							db
								.select()
								.from(tables.sandboxScript)
								.where(eq(tables.sandboxScript.pluginRevisionId, first.revisionId)),
						)).length,
					).toBe(5);
					expect(yield* repository.listPersistedLivenessContentHashes(cleanupNow)).toContain(
						"fixture.task-v1",
					);
					yield* session.run((db) => db.delete(tables.sandboxWorkflowReference));
					yield* repository.deleteUnreferencedScripts(new Set(), cleanupInput);
					expect(
						yield* session.run((db) =>
							db
								.select()
								.from(tables.sandboxScript)
								.where(eq(tables.sandboxScript.pluginRevisionId, first.revisionId)),
						),
					).toEqual([]);
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"deletes only unreferenced inactive private tombstones",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const installations = yield* PluginInstallationRepository;
					const installed = yield* installRevisionPackage(revisionPackage("notes"), owner);
					yield* installations.remove(installed.installation.id);
					yield* repository.deactivate(installed.pluginId);
					expect(yield* repository.deleteInactiveUnreferencedPlugins(500)).toEqual([]);
					yield* session.run((db) =>
						db
							.update(tables.pluginInstallation)
							.set({ uninstalledAt: expired })
							.where(eq(tables.pluginInstallation.id, installed.installation.id)),
					);
					yield* repository.pruneRevisionArtifacts({ ...cleanupInput, retryWindowDays: 7 });
					expect(yield* repository.deleteInactiveUnreferencedPlugins(500)).toEqual([
						{ id: installed.pluginId },
					]);
					expect(yield* session.run((db) => db.select().from(tables.pluginRevision))).toEqual([]);
				}),
			testTimeout,
		);
		test.effect(
			"prunes plugin artifacts after 168 elapsed hours across DST transitions",
			() =>
				Effect.gen(function* () {
					const cases = [
						{ timeZone: "Europe/Berlin", uninstalledAt: "2026-03-25T06:00:00Z" },
						{ timeZone: "Europe/Berlin", uninstalledAt: "2026-10-22T06:00:00Z" },
						{ timeZone: "Australia/Lord_Howe", uninstalledAt: "2026-10-01T06:00:00Z" },
					];
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const installations = yield* PluginInstallationRepository;
					for (const fixture of cases) {
						const packageSlug = [
							"dst",
							fixture.timeZone.toLowerCase().replaceAll("/", "-"),
							fixture.uninstalledAt.slice(0, 10),
						].join("-");
						const installed = yield* installRevisionPackage(revisionPackage(packageSlug), owner);
						yield* installations.remove(installed.installation.id);
						yield* repository.deactivate(installed.pluginId);
						const uninstalledAt = DateTime.makeUnsafe(fixture.uninstalledAt);
						yield* session.run((db) =>
							db
								.update(tables.pluginInstallation)
								.set({ uninstalledAt: DateTime.toDateUtc(uninstalledAt) })
								.where(eq(tables.pluginInstallation.id, installed.installation.id)),
						);
						const beforeExpiry = DateTime.toDateUtc(
							DateTime.add(uninstalledAt, { hours: 167, minutes: 59, seconds: 59 }),
						);
						const expiresAt = DateTime.toDateUtc(DateTime.add(uninstalledAt, { hours: 168 }));
						const beforeRows = yield* session.transaction(
							Effect.gen(function* () {
								yield* session.run((db) =>
									db.execute(sql`select set_config('TimeZone', ${fixture.timeZone}, true)`),
								);
								yield* repository.pruneRevisionArtifacts({
									limit: 500,
									now: beforeExpiry,
									retryWindowDays: 7,
								});
								return yield* session.run((db) =>
									db
										.select()
										.from(tables.pluginInstallation)
										.where(eq(tables.pluginInstallation.id, installed.installation.id)),
								);
							}),
						);
						expect(beforeRows).toHaveLength(1);
						const expiredRows = yield* session.transaction(
							Effect.gen(function* () {
								yield* session.run((db) =>
									db.execute(sql`select set_config('TimeZone', ${fixture.timeZone}, true)`),
								);
								yield* repository.pruneRevisionArtifacts({
									limit: 500,
									now: expiresAt,
									retryWindowDays: 7,
								});
								return yield* session.run((db) =>
									db
										.select()
										.from(tables.pluginInstallation)
										.where(eq(tables.pluginInstallation.id, installed.installation.id)),
								);
							}),
						);
						expect(expiredRows).toHaveLength(0);
					}
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"keeps a script alive through each retention reference on its own",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const initial = revisionPackage();
					const first = yield* installRevisionPackage(initial, owner);
					const second = yield* installRevisionPackage(
						revisionPackage("fixture", "v2", "fixture-entity", initial.manifest.metadata.packageId),
						owner,
					);
					const scripts = yield* session.run((db) => db.select().from(tables.sandboxScript));
					const scriptIn = (revisionId: string, slug: string) => {
						const script = scripts.find(
							(candidate) => candidate.pluginRevisionId === revisionId && candidate.slug === slug,
						);
						assert(script);
						return script;
					};
					const automation = scriptIn(first.revisionId, "fixture.automation");
					const task = scriptIn(first.revisionId, "fixture.task");
					const newer = scriptIn(second.revisionId, "fixture.task");
					const configRevisionId = first.installation.activeConfigRevisionId;
					assert(configRevisionId);
					yield* session.run((db) =>
						db
							.insert(tables.automationTrigger)
							.values({
								depth: 0,
								source: "api",
								operation: "emit",
								category: "signal",
								lane: "interactive",
								occurredAt: expired,
								id: "liveness-trigger",
								resourceKind: "signal",
								initiatorKind: "system",
								payloadPrunedAt: expired,
								executionId: "liveness-command",
								rootExecutionId: "liveness-command",
							}),
					);
					const run = (
						overrides: Partial<typeof tables.scriptRun.$inferInsert>,
					): typeof tables.scriptRun.$inferInsert => ({
						status: "failed",
						id: "liveness-run",
						kind: "after-hook",
						hookName: "Fixture",
						artifactsExpireAt: expired,
						scriptSlug: automation.slug,
						triggerId: "liveness-trigger",
						hookSlug: "fixture.automation",
						scriptContentHash: automation.contentHash,
						...overrides,
					});
					const revisionRun = (overrides: Partial<typeof tables.scriptRun.$inferInsert>) =>
						run({
							executionUserId: "owner",
							pluginId: first.pluginId,
							pluginRevisionId: first.revisionId,
							pluginConfigRevisionId: configRevisionId,
							...overrides,
						});
					const reference = { executionId: "liveness-workflow" };
					const cases = [
						{ alive: [], name: "no reference", dead: [automation, task] },
						{
							dead: [task],
							alive: [automation],
							name: "a run of the script",
							run: run({ sandboxScriptId: automation.id }),
						},
						{
							dead: [],
							alive: [automation, task],
							name: "a running run of the revision",
							run: revisionRun({ status: "running", sandboxScriptId: automation.id }),
						},
						{
							dead: [],
							alive: [automation, task],
							name: "a run of the revision with unexpired artifacts",
							run: revisionRun({
								status: "succeeded",
								artifactsExpireAt: unexpired,
								sandboxScriptId: automation.id,
							}),
						},
						{
							dead: [task],
							alive: [automation],
							name: "an expired run of the revision",
							run: revisionRun({ status: "succeeded", sandboxScriptId: automation.id }),
						},
						{
							dead: [],
							alive: [automation, task],
							name: "a workflow reference to a sibling script",
							workflowReference: { ...reference, scriptId: task.id },
						},
						{
							alive: [],
							dead: [automation, task],
							name: "a workflow reference to another revision",
							workflowReference: { ...reference, scriptId: newer.id },
						},
					];
					for (const { dead, alive, run: runValues, workflowReference } of cases) {
						yield* session.run((db) => db.delete(tables.scriptRun));
						yield* session.run((db) => db.delete(tables.sandboxWorkflowReference));
						if (runValues) {
							yield* session.run((db) => db.insert(tables.scriptRun).values(runValues));
						}
						if (workflowReference) {
							yield* session.run((db) =>
								db.insert(tables.sandboxWorkflowReference).values(workflowReference),
							);
						}
						const hashes = yield* repository.listPersistedLivenessContentHashes(cleanupNow);
						expect(alive.every(({ contentHash }) => hashes.includes(contentHash))).toBe(true);
						expect(dead.some(({ contentHash }) => hashes.includes(contentHash))).toBe(false);
					}
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"prunes a config payload unless a workflow reference names its installation or plugin",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const installations = yield* PluginInstallationRepository;
					const mine = yield* installRevisionPackage(revisionPackage(), owner);
					const other = yield* installRevisionPackage(
						revisionPackage("other", "v1", "other-entity"),
						owner,
					);
					const scriptOf = (revisionId: string) =>
						session
							.run((db) =>
								db
									.select()
									.from(tables.sandboxScript)
									.where(eq(tables.sandboxScript.pluginRevisionId, revisionId)),
							)
							.pipe(
								Effect.map(([script]) => {
									assert(script);
									return script;
								}),
							);
					const mineScript = yield* scriptOf(mine.revisionId);
					const otherScript = yield* scriptOf(other.revisionId);
					const cases = [
						{ pruned: true, reference: null },
						{
							pruned: false,
							reference: { scriptId: otherScript.id, pluginInstallationId: mine.installation.id },
						},
						{ pruned: false, reference: { scriptId: mineScript.id, pluginInstallationId: null } },
						{ pruned: true, reference: { scriptId: otherScript.id, pluginInstallationId: null } },
					];
					for (const [index, { pruned, reference }] of cases.entries()) {
						yield* session.run((db) => db.delete(tables.sandboxWorkflowReference));
						const [active] = yield* session.run((db) =>
							db
								.select()
								.from(tables.pluginInstallation)
								.where(eq(tables.pluginInstallation.id, mine.installation.id)),
						);
						const targetId = active?.activeConfigRevisionId;
						assert(targetId);
						yield* installations.updateState({
							sortOrder: 0,
							isHidden: false,
							id: mine.installation.id,
							config: { token: `token-${index}` },
						});
						if (reference) {
							yield* session.run((db) =>
								db
									.insert(tables.sandboxWorkflowReference)
									.values({ ...reference, executionId: "prune-workflow" }),
							);
						}
						yield* repository.pruneRevisionArtifacts({ ...cleanupInput, retryWindowDays: 7 });
						const [target] = yield* session.run((db) =>
							db
								.select()
								.from(tables.pluginConfigRevision)
								.where(eq(tables.pluginConfigRevision.id, targetId)),
						);
						assert(target);
						expect(target.encryptedPayload === null).toBe(pruned);
					}
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"keeps a private plugin this release can't read out of bulk reads but reachable by its owner",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repository = yield* PluginRepository;
					const packageId = testPluginPackageId();
					yield* seedPluginRevision({
						packageId,
						ownerId: owner,
						userIds: [owner],
						pluginId: "unreadable-plugin",
						revisionId: "unreadable-revision",
						storedManifest: (manifest) => Struct.omit(manifest, ["ryotRelease"]),
					});
					const readableId = yield* session.transaction(
						Effect.gen(function* () {
							yield* repository.lockIngestion();
							return yield* repository.persist(revisionPackage("readable"), {
								scope: "user",
								ownerId: owner,
							});
						}),
					);
					const incompatible = new PluginRevisionIncompatibleError({
						pluginId: "unreadable-plugin",
						requirement: { code: "rebuild-required" },
					});
					expect((yield* repository.listPrivateForUser(owner)).map(({ id }) => id)).toEqual([
						readableId,
					]);
					expect(yield* repository.listUnreadablePrivateForUser(owner)).toMatchObject([
						{ packageId, id: "unreadable-plugin", unreadable: incompatible },
					]);
					expect(
						yield* repository.findPrivateTargetForUser("unreadable-plugin", owner),
					).toMatchObject({ packageId, scope: "user", unreadable: incompatible });
					expect(yield* repository.findPrivateByPackageIdForUser(packageId, owner)).toMatchObject({
						status: "active",
						id: "unreadable-plugin",
					});
					assertExitFails(
						yield* Effect.exit(repository.findPrivateByIdForUser("unreadable-plugin", owner)),
						incompatible,
					);
				}),
			testTimeout,
		);
	});
});
