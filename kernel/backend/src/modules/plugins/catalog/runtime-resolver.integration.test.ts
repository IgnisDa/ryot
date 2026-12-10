import { describe, expect } from "bun:test";

import type { PluginClientEntry, PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginProviderOperation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import {
	EntitySchemaSlug,
	PluginId,
	type PluginPackageId,
	SandboxProviderId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import { definitionLookup } from "@ryot-io/definitions/snapshot";
import {
	clientArtifactMetadata,
	clientDeclarationHash,
	type PluginClientImport,
	pluginExportSpecifier,
} from "@ryot-io/plugin-client-contract";
import { assert } from "@ryot-io/testing/assert";
import { makeRecordingTracer } from "@ryot-io/testing/recording-tracer";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq, sql } from "drizzle-orm";
import { Effect, Result, type Tracer } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginInstallationRepository } from "../installations/repository";
import { PluginRepository } from "../packages/repository";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "../packages/revision.test-support";
import type { NormalizedPlugin } from "../packages/types";
import { fixturePluginSource, recordedAsBuilt } from "../source.test-support";
import { PluginRuntimeResolver } from "./runtime-resolver";

const owner = UserId.make("owner");
const other = UserId.make("recipient");

const operationPackage = (version: string, packageId?: PluginPackageId) => {
	const value = revisionPackage("whiskey", version, undefined, packageId);
	return {
		...value,
		manifest: {
			...value.manifest,
			operations: [
				{
					auth: "user" as const,
					slug: "same-operation",
					description: "Operation",
					input: { type: "object" },
					title: "Fixture operation",
					output: { type: "string" },
					scriptSlug: "whiskey.task",
					demoAccess: "allowed" as const,
					hints: { readOnly: true, idempotent: true, destructive: false },
				},
			],
		},
	};
};

const providerScriptFields = {
	runtimeImports: [],
	kind: "provider" as const,
	capabilities: [] as const,
	oauthConnectionFields: [] as const,
	executableDependencies: [] as const,
	requiredPluginConfigKeys: [] as const,
	optionalPluginConfigKeys: [] as const,
};

const providerScript = (
	slug: string,
	providerOperations: ReadonlyArray<PluginProviderOperation>,
	fields: { readonly translationInputs?: { readonly "multi-entity": [] } } = {},
) => ({
	...providerScriptFields,
	...fields,
	slug,
	name: slug,
	providerOperations,
	entry: `backend/${slug}.sandbox.ts`,
});

const multiProvider = (slug: string) => ({
	slug,
	name: { key: `test.${slug}` },
	information: { source: "fixture" },
	rootEntitySchemaSlug: "multi-entity",
});

const multiProviderPackage = (
	version: string,
	retired: boolean,
	packageId?: PluginPackageId,
): NormalizedPlugin => {
	const value = revisionPackage("multi", version, undefined, packageId);
	const manifest: PluginManifest = {
		...value.manifest,
		providers: [
			multiProvider("multi-provider"),
			multiProvider("multi-second"),
			...(retired ? [multiProvider("multi-retired")] : []),
		],
		scripts: [
			...value.manifest.scripts.filter(({ kind }) => kind !== "provider"),
			{
				...providerScript(
					"multi-provider",
					["details", "search", "resolve", "translate", "search-options"],
					{ translationInputs: { "multi-entity": [] } },
				),
				searchOptionsSchema: { fields: {} },
			},
			providerScript("multi-second", ["details"]),
			...(retired ? [providerScript("multi-retired", ["details"])] : []),
		],
	};
	return {
		manifest,
		recordedManifest: manifest,
		source: fixturePluginSource,
		contentHash: `multi-${version}`,
		catalogs: manifestCatalogs(manifest),
		scripts: revisionScripts(manifest, version),
	};
};

const schedulePackage = () => {
	const value = revisionPackage("whiskey");
	return {
		...value,
		manifest: {
			...value.manifest,
			crons: [
				{
					slug: "scheduled",
					description: "Scheduled",
					scriptSlug: "whiskey.task",
					schedule: { cron: "* * * * *" },
				},
			],
		},
	};
};

const withClient = (
	value: ReturnType<typeof revisionPackage>,
	client: PluginClientEntry,
	imports: readonly PluginClientImport[],
	dependencies?: PluginManifest["dependencies"],
) => {
	const files = [
		{
			staticImports: [],
			name: "index.html",
			contentType: "text/html; charset=utf-8",
			contents: new TextEncoder().encode("<!doctype html><html></html>"),
		},
		{
			name: "plugin.js",
			staticImports: [],
			contentType: "text/javascript; charset=utf-8",
			contents: new TextEncoder().encode(
				imports
					.map(
						(entry) =>
							`import ${JSON.stringify(pluginExportSpecifier(entry.reference, entry.exportName))};`,
					)
					.join("\n"),
			),
		},
	];
	return {
		...value,
		manifest: { ...value.manifest, client, ...(dependencies ? { dependencies } : {}) },
		compiledClient: {
			...clientArtifactMetadata(value.manifest.metadata.packageId, files, {
				imports,
				clientDeclarationHash: clientDeclarationHash(client),
			}),
			files,
		},
	};
};

describe("revision-backed runtime resolution", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"loads and decodes each revision's sections once and the client section only for listings",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const original = operationPackage("v1");
					const installed = yield* installRevisionPackage(original, owner);
					const spans: Tracer.Span[] = [];
					const tracer = Effect.withTracer(makeRecordingTracer(spans));
					const loads = () => ({
						client: spans.filter(({ name }) => name === "PluginRuntimeResolver.loadClientSection")
							.length,
						executable: spans.filter(
							({ name }) => name === "PluginRuntimeResolver.loadExecutableSections",
						).length,
					});
					for (let call = 0; call < 3; call++) {
						const plugin = yield* runtime
							.findPluginAvailableToUser(owner, installed.pluginId)
							.pipe(tracer);
						expect(plugin?.manifest.operations.length).toBe(1);
						expect(yield* runtime.listOperationsAvailableToUser(owner).pipe(tracer)).toHaveLength(
							1,
						);
					}
					expect(loads()).toEqual({ client: 0, executable: 1 });
					for (let call = 0; call < 3; call++) {
						const [listed] = yield* runtime.listPluginsAvailableToUser(owner, true).pipe(tracer);
						expect(listed?.manifest.metadata.name).toEqual(original.manifest.metadata.name);
					}
					expect(loads()).toEqual({ client: 1, executable: 1 });
					const upgraded = yield* installRevisionPackage(
						operationPackage("v2", original.manifest.metadata.packageId),
						owner,
					);
					expect(upgraded.pluginId).toBe(installed.pluginId);
					yield* runtime.listPluginsAvailableToUser(owner, true).pipe(tracer);
					yield* runtime.listPluginsAvailableToUser(owner, true).pipe(tracer);
					expect(loads()).toEqual({ client: 2, executable: 2 });
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"selects same-name providers and operations by owner without system preference",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const privatePlugin = yield* installRevisionPackage(operationPackage("private"), owner);
					const system = yield* installRevisionPackage(operationPackage("system"));
					const ownReference = {
						slug: "whiskey-provider",
						owner: definitionOwner(privatePlugin.pluginId),
					};
					const ownProvider = yield* runtime.findProviderAvailableToUserByReference(
						owner,
						ownReference,
					);
					assert(ownProvider);
					expect(ownProvider.pluginId).toBe(privatePlugin.pluginId);
					expect(
						(yield* runtime.findSchemaProviderByReference({
							slug: "whiskey-provider",
							owner: definitionOwner(system.pluginId),
						}))?.provider.pluginId,
					).toBe(system.pluginId);
					expect(yield* runtime.findSchemaProviderByReference(ownReference)).toBeNull();
					expect(
						yield* runtime.findProviderAvailableToUserByReference(other, ownReference),
					).toBeNull();
					expect(
						yield* runtime.findProviderAvailableToUserByReference(owner, {
							slug: "whiskey-provider",
							owner: { kind: "kernel" },
						}),
					).toBeNull();
					expect(
						yield* runtime.findAuthorizedSchemaProviderById({
							providerId: ownProvider.id,
							entitySchema: {
								owner: definitionOwner(system.pluginId),
								slug: EntitySchemaSlug.make("whiskey-entity"),
							},
						}),
					).toBeNull();
					expect(
						(yield* runtime.findOperationAvailableToUser({
							userId: owner,
							operationSlug: "same-operation",
							pluginId: privatePlugin.pluginId,
						}))?.script.contentHash,
					).toBe("whiskey.task-private");
					expect(
						(yield* runtime.findOperationAvailableToUser({
							userId: owner,
							pluginId: system.pluginId,
							operationSlug: "same-operation",
						}))?.script.contentHash,
					).toBe("whiskey.task-system");
					expect(
						yield* runtime.findOperationAvailableToUser({
							userId: other,
							operationSlug: "same-operation",
							pluginId: privatePlugin.pluginId,
						}),
					).toBeNull();
					expect(
						yield* runtime.findOperationAvailableToUser({
							userId: owner,
							operationSlug: "same-operation",
							pluginId: PluginId.make("absent"),
						}),
					).toBeNull();
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"resolves provider declarations and operation-specific scripts from the active revision",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const installed = yield* installRevisionPackage(revisionPackage());
					const fixtureProvider = yield* runtime.findSchemaProviderByReference({
						slug: "fixture-provider",
						owner: definitionOwner(installed.pluginId),
					});
					assert(fixtureProvider);
					expect(fixtureProvider.entitySchemaSlug).toBe<unknown>("fixture-entity");
					expect(fixtureProvider.provider.pluginId).toBe(installed.pluginId);
					expect((yield* runtime.resolveDetailsScript(fixtureProvider.provider.id)).slug).toBe(
						"fixture-provider.details",
					);
					expect((yield* runtime.resolveSearchScript(fixtureProvider.provider.id)).slug).toBe(
						"fixture-provider.search",
					);
					expect(
						(yield* runtime.resolveUserDetailsScript(owner, fixtureProvider.provider.id))
							.pluginRevisionId,
					).toBe(installed.revisionId);
					const fixtureReference = {
						slug: "fixture-provider",
						owner: definitionOwner(installed.pluginId),
					};
					expect(
						(yield* runtime.findProviderAvailableToUserByReference(owner, fixtureReference))?.id,
					).toBe(fixtureProvider.provider.id);
					expect(
						yield* runtime.findProviderAvailableToUserByReference(other, fixtureReference),
					).toBeNull();
					expect(
						yield* runtime.findAuthorizedSchemaProviderById({
							providerId: fixtureProvider.provider.id,
							entitySchema: {
								owner: definitionOwner(installed.pluginId),
								slug: EntitySchemaSlug.make("fixture-entity"),
							},
						}),
					).not.toBeNull();
					expect(
						yield* runtime.findAuthorizedSchemaProviderById({
							providerId: fixtureProvider.provider.id,
							entitySchema: {
								owner: definitionOwner("foreign"),
								slug: EntitySchemaSlug.make("fixture-entity"),
							},
						}),
					).toBeNull();
					expect(
						yield* runtime.findAuthorizedSchemaProviderById({
							providerId: fixtureProvider.provider.id,
							entitySchema: {
								owner: definitionOwner(installed.pluginId),
								slug: EntitySchemaSlug.make("wrong-entity"),
							},
						}),
					).toBeNull();
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"returns contextual errors for unknown, inactive, and undeclared provider operations",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const plugins = yield* PluginRepository;
					const installed = yield* installRevisionPackage(revisionPackage());
					const provider = yield* runtime.findSchemaProviderByReference({
						slug: "fixture-provider",
						owner: definitionOwner(installed.pluginId),
					});
					assert(provider);
					const unsupported = yield* Effect.result(
						runtime.resolveTranslateScript(provider.provider.id),
					);
					assert(Result.isFailure(unsupported));
					expect(unsupported.failure).toMatchObject({
						operation: "translate",
						reason: "unsupported_operation",
						providerSlug: "fixture-provider",
						_tag: "UnsupportedProviderOperationError",
					});
					expect(
						yield* runtime.findActiveProviderById(SandboxProviderId.make("absent")),
					).toBeNull();
					yield* plugins.deactivate(installed.pluginId);
					const inactive = yield* Effect.result(runtime.resolveDetailsScript(provider.provider.id));
					assert(Result.isFailure(inactive));
					expect(inactive.failure).toMatchObject({ reason: "inactive_provider" });
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"excludes hidden, unhealthy, and uninstalled installations from new resolution",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const installations = yield* PluginInstallationRepository;
					const installed = yield* installRevisionPackage(revisionPackage());
					yield* installations.updateState({
						config: {},
						sortOrder: 0,
						isHidden: true,
						id: installed.installation.id,
					});
					expect(yield* runtime.listPluginsAvailableToUser(owner)).toEqual([]);
					expect(
						yield* runtime.findScriptAvailableToUser(
							owner,
							installed.pluginId,
							"fixture-provider.details",
						),
					).toBeNull();
					expect((yield* runtime.listPluginsAvailableToUser(owner, true)).length).toBe(1);
					yield* installations.updateState({
						config: {},
						sortOrder: 0,
						isHidden: false,
						id: installed.installation.id,
					});
					yield* installations.updateHealth({
						healthReason: null,
						id: installed.installation.id,
						health: "needs-configuration",
					});
					expect(
						yield* runtime.findProviderAvailableToUserByReference(owner, {
							slug: "fixture-provider",
							owner: definitionOwner(installed.pluginId),
						}),
					).toBeNull();
					yield* installations.remove(installed.installation.id);
					expect(yield* runtime.listPluginsAvailableToUser(owner, true)).toEqual([]);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"uses the exact private installation for private package scripts",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const first = yield* installRevisionPackage(revisionPackage("notes"), owner);
					const second = yield* installRevisionPackage(revisionPackage("notes"), other);
					const ownScript = yield* runtime.findScriptAvailableToUser(
						owner,
						first.pluginId,
						"notes-provider.details",
					);
					const otherScript = yield* runtime.findScriptAvailableToUser(
						other,
						second.pluginId,
						"notes-provider.details",
					);
					assert(ownScript && otherScript);
					expect(ownScript.id).not.toBe(otherScript.id);
					expect(ownScript.pluginRevisionId).toBe(first.revisionId);
					expect(otherScript.pluginRevisionId).toBe(second.revisionId);
					expect(
						yield* runtime.findScriptAvailableToUser(
							other,
							first.pluginId,
							"notes-provider.details",
						),
					).toBeNull();
					expect((yield* runtime.listPluginsAvailableToUser(owner)).map(({ id }) => id)).toEqual([
						first.pluginId,
					]);
					expect(
						yield* runtime.findWorkflowScriptAvailableToUser(
							owner,
							first.pluginId,
							"notes-flow",
							second.installation.id,
						),
					).toBeNull();
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"resolves an active private script only for its executing user",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const privatePlugin = yield* installRevisionPackage(revisionPackage("retained"), owner);
					const systemPlugin = yield* installRevisionPackage(revisionPackage("retained"));
					const privateScript = yield* runtime.findScriptAvailableToUser(
						owner,
						privatePlugin.pluginId,
						"retained.task",
					);
					const systemScript = yield* runtime.findScriptAvailableToUser(
						owner,
						systemPlugin.pluginId,
						"retained.task",
					);
					assert(privateScript && systemScript);

					expect(privateScript.id).not.toBe(systemScript.id);
					expect(yield* runtime.findActiveScriptById(privateScript.id, owner)).toMatchObject({
						contentHash: "retained.task-v1",
						pluginId: privatePlugin.pluginId,
					});
					expect(yield* runtime.findActiveScriptById(privateScript.id, other)).toBeNull();
					expect(yield* runtime.findActiveScriptById(privateScript.id, null)).toBeNull();
					expect(yield* runtime.findActiveScriptById(systemScript.id, null)).toMatchObject({
						pluginId: systemPlugin.pluginId,
						contentHash: "retained.task-v1",
					});
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"keeps a staged revision's definitions, scripts and provider information out of effect until it activates",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const runtime = yield* PluginRuntimeResolver;
					const plugins = yield* PluginRepository;
					const definitions = yield* DefinitionRepository;
					const original = revisionPackage("notes", "v1");
					const installed = yield* installRevisionPackage(original, owner);
					const next = revisionPackage(
						"notes",
						"v2",
						"notes-entity",
						original.manifest.metadata.packageId,
					);
					const [entity] = next.manifest.entitySchemas;
					const [provider] = next.manifest.providers;
					assert(entity && provider);
					const staged = yield* session.transaction(
						plugins
							.lockIngestion()
							.pipe(
								Effect.andThen(
									plugins.persistRevision(
										recordedAsBuilt({
											...next,
											manifest: {
												...next.manifest,
												entitySchemas: [entity, { ...entity, slug: "notes-staged" }],
												providers: [{ ...provider, information: { source: "staged" } }],
											},
										}),
										{ scope: "user", ownerId: owner, pluginId: installed.pluginId },
									),
								),
							),
					);
					expect(staged.pluginId).toBe(installed.pluginId);
					const stagedEntity = { slug: "notes-staged", owner: definitionOwner(installed.pluginId) };
					const workflowHash = Effect.map(
						runtime.findWorkflowScriptAvailableToUser(
							owner,
							installed.pluginId,
							"notes-flow",
							installed.installation.id,
						),
						(script) => script?.contentHash,
					);
					const providerInformation = Effect.map(
						session.run((db) =>
							db
								.select({ information: tables.sandboxProvider.information })
								.from(tables.sandboxProvider)
								.where(eq(tables.sandboxProvider.pluginId, installed.pluginId)),
						),
						(rows) => rows.map(({ information }) => information),
					);
					expect(
						definitionLookup(
							yield* definitions.getUserSnapshot(owner, { listed: false }),
						).getEntitySchema(stagedEntity),
					).toBeUndefined();
					expect(yield* workflowHash).toBe("notes.workflow-v1");
					expect(yield* providerInformation).toEqual([{ source: "fixture" }]);
					yield* session.transaction(plugins.activateRevision(staged));
					expect(
						definitionLookup(
							yield* definitions.getUserSnapshot(owner, { listed: false }),
						).getEntitySchema(stagedEntity)?.pluginId,
					).toBe(installed.pluginId);
					yield* (yield* PluginInstallationRepository).updateState({
						config: {},
						sortOrder: 0,
						isHidden: false,
						id: installed.installation.id,
					});
					expect(yield* workflowHash).toBe("notes.workflow-v2");
					expect(yield* providerInformation).toEqual([{ source: "staged" }]);
				}),
			testTimeout,
		);

		test.effect(
			"stages a first installation as a pending plugin with no active revision",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const runtime = yield* PluginRuntimeResolver;
					const plugins = yield* PluginRepository;
					const staged = yield* session.transaction(
						plugins
							.lockIngestion()
							.pipe(
								Effect.andThen(
									plugins.persistRevision(recordedAsBuilt(revisionPackage("fresh")), {
										scope: "user",
										ownerId: owner,
									}),
								),
							),
					);
					expect(
						yield* session.run((db) =>
							db
								.select({
									status: tables.plugin.status,
									activeRevisionId: tables.plugin.activeRevisionId,
								})
								.from(tables.plugin)
								.where(eq(tables.plugin.id, staged.pluginId)),
						),
					).toEqual([{ status: "pending", activeRevisionId: null }]);
					expect(yield* runtime.findPluginAvailableToUser(owner, staged.pluginId)).toBeNull();
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"keeps captured catalog operations pinned while new requests select the upgraded revision",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const original = revisionPackage("notes", "v1");
					const first = yield* installRevisionPackage(original, owner);
					const captured = yield* runtime.findPluginAvailableToUser(owner, first.pluginId);
					assert(captured);
					const oldScript = yield* runtime.findWorkflowScriptInAvailablePlugin(
						captured,
						"notes-flow",
					);
					assert(oldScript);
					const second = yield* installRevisionPackage(
						revisionPackage("notes", "v2", "notes-entity", original.manifest.metadata.packageId),
						owner,
					);
					expect(second.pluginId).toBe(first.pluginId);
					expect(second.installation.id).toBe(first.installation.id);
					expect(second.revisionId).not.toBe(first.revisionId);
					expect(
						(yield* runtime.findWorkflowScriptInAvailablePlugin(captured, "notes-flow"))?.id,
					).toBe(oldScript.id);
					expect(
						(yield* runtime.findWorkflowScriptAvailableToUser(
							owner,
							first.pluginId,
							"notes-flow",
							first.installation.id,
						))?.contentHash,
					).toBe("notes.workflow-v2");
					expect(
						yield* runtime.findActiveScriptById(SandboxScriptId.make(oldScript.id), owner),
					).toBeNull();
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"requires configuration to belong to the selected package before exposing a ready catalog entry",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const plugins = yield* PluginRepository;
					const original = revisionPackage("notes", "v1");
					const installed = yield* installRevisionPackage(original, owner);
					yield* (yield* DatabaseSession).transaction(
						plugins.persist(
							revisionPackage("notes", "v2", "notes-entity", original.manifest.metadata.packageId),
							{ scope: "user", ownerId: owner },
						),
					);
					expect(yield* runtime.listPluginsAvailableToUser(owner)).toEqual([]);
					const [pending] = yield* runtime.listPluginsAvailableToUser(owner, true);
					expect(pending?.id).toBe(installed.pluginId);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"recomputes effective definitions and includes installing private packages only when requested",
			() =>
				Effect.gen(function* () {
					const definitions = yield* DefinitionRepository;
					const installations = yield* PluginInstallationRepository;
					const installed = yield* installRevisionPackage(revisionPackage("notes"), owner);
					const effective = (listed: boolean) => definitions.getUserSnapshot(owner, { listed });
					const reference = { slug: "notes-entity", owner: definitionOwner(installed.pluginId) };
					expect(
						definitionLookup(yield* effective(false)).getEntitySchema(reference)?.pluginId,
					).toBe(installed.pluginId);
					yield* installations.updateHealth({
						healthReason: null,
						health: "installing",
						id: installed.installation.id,
					});
					expect(
						definitionLookup(yield* effective(false)).getEntitySchema(reference),
					).toBeUndefined();
					expect(
						definitionLookup(yield* effective(true)).getEntitySchema(reference)?.pluginId,
					).toBe(installed.pluginId);
					yield* installations.updateHealth({
						health: "incompatible",
						healthReason: "conflict",
						id: installed.installation.id,
					});
					expect(
						definitionLookup(yield* effective(true)).getEntitySchema(reference),
					).toBeUndefined();
					const runtime = yield* PluginRuntimeResolver;
					expect(yield* runtime.listPluginsAvailableToUser(owner, true)).toEqual([]);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"keeps same-name schema definitions independent across owners",
			() =>
				Effect.gen(function* () {
					const repository = yield* DefinitionRepository;
					const privatePackage = revisionPackage("notes", "v1", "shared-entity");
					const entity = privatePackage.manifest.entitySchemas[0];
					assert(entity);
					const privatePlugin = yield* installRevisionPackage(
						{
							...privatePackage,
							manifest: {
								...privatePackage.manifest,
								entitySchemas: [
									...privatePackage.manifest.entitySchemas,
									{ ...entity, slug: "notes-extra" },
								],
							},
						},
						owner,
					);
					const system = yield* installRevisionPackage(
						revisionPackage("shared", "v1", "shared-entity"),
					);
					const definitions = yield* repository.getUserSnapshot(owner, { listed: false });
					expect(
						definitionLookup(definitions).getEntitySchema({
							slug: "shared-entity",
							owner: definitionOwner(system.pluginId),
						})?.pluginId,
					).toBe(system.pluginId);
					expect(
						definitionLookup(definitions).getEntitySchema({
							slug: "shared-entity",
							owner: definitionOwner(privatePlugin.pluginId),
						})?.pluginId,
					).toBe(privatePlugin.pluginId);
					expect(
						definitionLookup(definitions).getEntitySchema({
							slug: "notes-extra",
							owner: definitionOwner(privatePlugin.pluginId),
						})?.pluginId,
					).toBe(privatePlugin.pluginId);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"resolves cron and bootstrap declarations against their package revision",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const packageValue = revisionPackage();
					const installed = yield* installRevisionPackage({
						...packageValue,
						manifest: {
							...packageValue.manifest,
							userBootstrap: [
								{ slug: "user-startup", scriptSlug: "fixture.task", description: "User startup" },
							],
							crons: [
								{
									slug: "scheduled",
									description: "Scheduled",
									scriptSlug: "fixture.task",
									schedule: { cron: "* * * * *" },
								},
							],
						},
					});
					expect(
						(yield* runtime.resolveActivePluginCron({
							cronSlug: "scheduled",
							pluginId: installed.pluginId,
						}))?.script.pluginRevisionId,
					).toBe(installed.revisionId);
					expect(
						(yield* runtime.resolveActivePluginUserBootstrap({
							pluginId: installed.pluginId,
							bootstrapSlug: "user-startup",
						}))?.script.pluginRevisionId,
					).toBe(installed.revisionId);
					expect(
						(yield* runtime.resolveInstallationBootstrap(installed.installation.id))?.entries,
					).toHaveLength(1);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"schedules private crons only for ready enabled exact installations",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const installations = yield* PluginInstallationRepository;
					const packageValue = revisionPackage("notes");
					const installed = yield* installRevisionPackage(
						{
							...packageValue,
							manifest: {
								...packageValue.manifest,
								crons: [
									{
										slug: "scheduled",
										scriptSlug: "notes.task",
										description: "Scheduled",
										schedule: { cron: "* * * * *" },
									},
								],
							},
						},
						owner,
					);
					expect(
						(yield* runtime.listPrivateCronSchedules()).map(({ installationId }) => installationId),
					).toEqual([installed.installation.id]);
					expect(
						(yield* runtime.resolvePrivatePluginCron({
							cronSlug: "scheduled",
							installationId: installed.installation.id,
						}))?.userId,
					).toBe(owner);
					yield* installations.updateState({
						config: {},
						sortOrder: 0,
						isHidden: true,
						id: installed.installation.id,
					});
					expect(yield* runtime.listPrivateCronSchedules()).toEqual([]);
					expect(
						yield* runtime.resolvePrivatePluginCron({
							cronSlug: "scheduled",
							installationId: installed.installation.id,
						}),
					).toBeNull();
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"quarantines a private same-name schedule without removing the system schedule",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const installations = yield* PluginInstallationRepository;
					const privatePlugin = yield* installRevisionPackage(schedulePackage(), owner);
					const system = yield* installRevisionPackage(schedulePackage());
					expect(
						(yield* runtime.listPrivateCronSchedules()).map(({ installationId }) => installationId),
					).toEqual([privatePlugin.installation.id]);
					expect(
						(yield* runtime.listSystemCronSchedules()).map(({ pluginId }) => pluginId),
					).toEqual([system.pluginId]);
					expect(
						yield* runtime.resolveActivePluginCron({
							cronSlug: "scheduled",
							pluginId: privatePlugin.pluginId,
						}),
					).toBeNull();
					expect(
						yield* runtime.resolvePrivatePluginCron({
							cronSlug: "scheduled",
							installationId: system.installation.id,
						}),
					).toBeNull();
					yield* installations.updateHealth({
						health: "incompatible",
						id: privatePlugin.installation.id,
						healthReason: "Identity conflict",
						incompatibilityReason: "package-identity-conflict",
					});
					expect(yield* runtime.listPrivateCronSchedules()).toEqual([]);
					expect(
						yield* runtime.resolvePrivatePluginCron({
							cronSlug: "scheduled",
							installationId: privatePlugin.installation.id,
						}),
					).toBeNull();
					expect(
						(yield* runtime.resolveActivePluginCron({
							cronSlug: "scheduled",
							pluginId: system.pluginId,
						}))?.script.pluginId,
					).toBe(system.pluginId);
				}),
			testTimeout,
		);
	});
});

describe("package selection for a user", () => {
	const quarantine = Effect.fn(function* (installationId: string) {
		const installations = yield* PluginInstallationRepository;
		yield* installations.updateHealth({
			id: installationId,
			health: "incompatible",
			healthReason: "Identity conflict",
			incompatibilityReason: "package-identity-conflict",
		});
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"selects a private installation when it is the only claim",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const packageId = testPluginPackageId();
					const privatePlugin = yield* installRevisionPackage(
						revisionPackage("whiskey", "v1", undefined, packageId),
						owner,
					);
					expect(yield* runtime.resolveUserPackage(owner, packageId)).toEqual<unknown>({
						kind: "effective",
						pluginId: privatePlugin.pluginId,
					});
					expect(yield* runtime.resolveUserPackage(other, packageId)).toEqual({ kind: "absent" });
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"switches to the system copy when the private copy is quarantined",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const packageId = testPluginPackageId();
					const privatePlugin = yield* installRevisionPackage(
						revisionPackage("whiskey", "private", undefined, packageId),
						owner,
					);
					yield* quarantine(privatePlugin.installation.id);
					const system = yield* installRevisionPackage(
						revisionPackage("whiskey", "system", undefined, packageId),
					);
					expect(yield* runtime.resolveUserPackage(owner, packageId)).toEqual<unknown>({
						kind: "effective",
						pluginId: system.pluginId,
					});
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"reports a quarantined private copy when nothing else claims the package",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const packageId = testPluginPackageId();
					const privatePlugin = yield* installRevisionPackage(
						revisionPackage("whiskey", "v1", undefined, packageId),
						owner,
					);
					yield* quarantine(privatePlugin.installation.id);
					expect(yield* runtime.resolveUserPackage(owner, packageId)).toEqual<unknown>({
						kind: "quarantined",
						pluginId: privatePlugin.pluginId,
					});
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"selects a hidden system copy over a quarantined private copy without exposing its operations",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const installations = yield* PluginInstallationRepository;
					const packageId = testPluginPackageId();
					const privatePlugin = yield* installRevisionPackage(
						operationPackage("private", packageId),
						owner,
					);
					yield* quarantine(privatePlugin.installation.id);
					const system = yield* installRevisionPackage(operationPackage("system", packageId));
					yield* installations.updateState({
						config: {},
						sortOrder: 0,
						isHidden: true,
						id: system.installation.id,
					});
					expect(yield* runtime.resolveUserPackage(owner, packageId)).toEqual<unknown>({
						kind: "effective",
						pluginId: system.pluginId,
					});
					expect(
						yield* runtime.findOperationAvailableToUser({
							userId: owner,
							pluginId: system.pluginId,
							operationSlug: "same-operation",
						}),
					).toBeNull();
				}),
			testTimeout,
		);
	});
});

describe("catalog reads across revision boundaries", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"projects client imports from each selected revision artifact without rebinding captured catalogs",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const target = revisionPackage("whiskey");
					const reference = {
						scope: "system" as const,
						packageId: target.manifest.metadata.packageId,
					};
					const targetClient: PluginClientEntry = {
						homeView: null,
						exports: {
							card: {
								kind: "component",
								entry: "client/card.tsx",
								automaticEntityPresentations: false,
							},
							other: {
								kind: "component",
								entry: "client/other.tsx",
								automaticEntityPresentations: false,
							},
						},
					};
					yield* installRevisionPackage(withClient(target, targetClient, []));
					const original = revisionPackage("whiskey");
					const client: PluginClientEntry = {
						homeView: null,
						exports: {
							home: {
								kind: "component",
								entry: "client/home.tsx",
								automaticEntityPresentations: false,
							},
						},
					};
					const firstImport: PluginClientImport = { reference, exportName: "card" };
					const secondImport: PluginClientImport = { reference, exportName: "other" };
					const installed = yield* installRevisionPackage(
						withClient(original, client, [firstImport], { target: reference }),
					);
					const listed = Effect.map(runtime.listPluginsAvailableToUser(owner, true), (plugins) =>
						plugins.find(({ id }) => id === installed.pluginId),
					);
					const captured = yield* listed;
					assert(captured);
					expect(captured.clientImports).toEqual([firstImport]);
					const next = revisionPackage(
						"whiskey",
						"v2",
						"whiskey-entity",
						original.manifest.metadata.packageId,
					);
					yield* installRevisionPackage(
						withClient(next, client, [secondImport], { target: reference }),
					);
					expect((yield* listed)?.clientImports).toEqual([secondImport]);
					expect(captured.clientImports).toEqual([firstImport]);
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"exposes only the catalog sections of the selected revision",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const client: PluginClientEntry = {
						homeView: null,
						exports: {
							home: {
								kind: "component",
								entry: "client/home.tsx",
								automaticEntityPresentations: false,
							},
						},
					};
					const withEntry = withClient(operationPackage("v1"), client, []);
					const withoutEntry = revisionPackage("notes");
					yield* installRevisionPackage(withEntry);
					yield* installRevisionPackage(withoutEntry);
					for (const listed of [false, true]) {
						expect(
							(yield* runtime.listPluginsAvailableToUser(owner, listed)).map(
								({ manifest }) => manifest,
							),
						).toEqual(
							[withEntry, withoutEntry]
								.sort((left, right) =>
									compareCodeUnits(
										left.manifest.metadata.packageId,
										right.manifest.metadata.packageId,
									),
								)
								.map(({ manifest }) => ({
									client: manifest.client,
									workflows: manifest.workflows,
									operations: manifest.operations,
									metadata: { name: manifest.metadata.name },
								})),
						);
					}
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"serves the upgraded manifest and the upgraded script rows after a reinstall",
			() =>
				Effect.gen(function* () {
					const plugins = yield* PluginRepository;
					const runtime = yield* PluginRuntimeResolver;
					const original = revisionPackage("fixture", "v1");
					const first = yield* installRevisionPackage(original);
					const provider = yield* runtime.findSchemaProviderByReference({
						slug: "fixture-provider",
						owner: definitionOwner(first.pluginId),
					});
					assert(provider);
					const firstScript = yield* runtime.resolveDetailsScript(provider.provider.id);
					expect((yield* plugins.listActiveSystemPlugins())[0]?.manifest.metadata.version).toBe(
						"v1",
					);

					const second = yield* installRevisionPackage(
						revisionPackage(
							"fixture",
							"v2",
							"fixture-entity",
							original.manifest.metadata.packageId,
						),
					);
					expect(second.revisionId).not.toBe(first.revisionId);
					expect((yield* plugins.listActiveSystemPlugins())[0]?.manifest.metadata.version).toBe(
						"v2",
					);
					const secondScript = yield* runtime.resolveDetailsScript(provider.provider.id);
					expect(secondScript.id).not.toBe(firstScript.id);
					expect(secondScript.contentHash).toBe("fixture-provider.details-v2");
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"stops resolving a deactivated plugin's provider while its revision stays readable",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const plugins = yield* PluginRepository;
					const runtime = yield* PluginRuntimeResolver;
					const installed = yield* installRevisionPackage(revisionPackage());
					const provider = yield* runtime.findSchemaProviderByReference({
						slug: "fixture-provider",
						owner: definitionOwner(installed.pluginId),
					});
					assert(provider);
					expect((yield* runtime.listPluginsAvailableToUser(owner)).length).toBe(1);

					yield* plugins.deactivate(installed.pluginId);
					const [revision] = yield* session.run((db) =>
						db
							.select({ providers: tables.pluginRevision.providers })
							.from(tables.pluginRevision)
							.where(eq(tables.pluginRevision.id, installed.revisionId)),
					);
					expect(revision?.providers).toHaveLength(1);
					expect(
						yield* runtime.findSchemaProviderByReference({
							slug: "fixture-provider",
							owner: definitionOwner(installed.pluginId),
						}),
					).toBeNull();
					expect(yield* runtime.findActiveProviderById(provider.provider.id)).toBeNull();
					expect(yield* runtime.listPluginsAvailableToUser(owner)).toEqual([]);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"stops resolving a provider the new active revision no longer declares",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const original = revisionPackage("fixture", "v1");
					const installed = yield* installRevisionPackage(original);
					const provider = yield* runtime.findSchemaProviderByReference({
						slug: "fixture-provider",
						owner: definitionOwner(installed.pluginId),
					});
					assert(provider);

					const upgraded = revisionPackage(
						"fixture",
						"v2",
						"fixture-entity",
						original.manifest.metadata.packageId,
					);
					yield* installRevisionPackage({
						...upgraded,
						scripts: upgraded.scripts.filter(({ metadata }) => metadata.kind !== "provider"),
						manifest: {
							...upgraded.manifest,
							providers: [],
							scripts: upgraded.manifest.scripts.filter(({ kind }) => kind !== "provider"),
						},
					});
					expect(
						yield* runtime.findSchemaProviderByReference({
							slug: "fixture-provider",
							owner: definitionOwner(installed.pluginId),
						}),
					).toBeNull();
					expect(yield* runtime.findActiveProviderById(provider.provider.id)).toBeNull();
				}),
			testTimeout,
		);
	});
});

describe("provider eligibility", () => {
	const eligibility = Effect.fn(function* (providerId: SandboxProviderId) {
		const runtime = yield* PluginRuntimeResolver;
		const outcome = (resolved: ReturnType<typeof runtime.resolveDetailsScript>) =>
			resolved.pipe(
				Effect.map(({ slug }) => slug),
				Effect.catchTag("UnsupportedProviderOperationError", ({ reason }) =>
					Effect.succeed(reason),
				),
			);
		const session = yield* DatabaseSession;
		const { rows: listed } = yield* session.run((db) =>
			db.execute(
				sql`select from user_sandbox_provider where user_id = ${owner} and id = ${providerId}`,
			),
		);
		const providerOperations = yield* session.run((db) =>
			db.execute<{ operation: string }>(
				sql`select operation from user_sandbox_provider_operation where user_id = ${owner} and provider_id = ${providerId}`,
				"objects",
			),
		);
		return {
			listed: listed.length === 1,
			details: yield* outcome(runtime.resolveDetailsScript(providerId)),
			active: (yield* runtime.findActiveProviderById(providerId)) !== null,
			operations: providerOperations.map(({ operation }) => operation).sort(),
			userSearch: yield* outcome(runtime.resolveUserSearchScript(owner, providerId)),
		};
	});

	const installProvider = Effect.fn(function* (packageValue: NormalizedPlugin = revisionPackage()) {
		const runtime = yield* PluginRuntimeResolver;
		const installed = yield* installRevisionPackage(packageValue);
		const provider = yield* runtime.findSchemaProviderByReference({
			slug: "fixture-provider",
			owner: definitionOwner(installed.pluginId),
		});
		assert(provider);
		return { ...installed, providerId: provider.provider.id };
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"exposes a declared provider with an effective root and matching scripts",
			() =>
				Effect.gen(function* () {
					const { providerId } = yield* installProvider();
					expect(yield* eligibility(providerId)).toEqual({
						listed: true,
						active: true,
						operations: ["details", "search"],
						details: "fixture-provider.details",
						userSearch: "fixture-provider.search",
					});
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"withdraws a provider slug removed in the new active revision",
			() =>
				Effect.gen(function* () {
					const original = revisionPackage("fixture", "v1");
					const { providerId } = yield* installProvider(original);
					const upgraded = revisionPackage(
						"fixture",
						"v2",
						"fixture-entity",
						original.manifest.metadata.packageId,
					);
					yield* installRevisionPackage({
						...upgraded,
						scripts: upgraded.scripts.filter(({ metadata }) => metadata.kind !== "provider"),
						manifest: {
							...upgraded.manifest,
							providers: [],
							scripts: upgraded.manifest.scripts.filter(({ kind }) => kind !== "provider"),
						},
					});
					expect(yield* eligibility(providerId)).toEqual({
						listed: false,
						active: false,
						operations: [],
						details: "inactive_provider",
						userSearch: "inactive_provider",
					});
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"withdraws a provider whose root differs from its declared root",
			() =>
				Effect.gen(function* () {
					const value = revisionPackage();
					const [entity] = value.manifest.entitySchemas;
					assert(entity);
					const { pluginId, providerId } = yield* installProvider({
						...value,
						manifest: {
							...value.manifest,
							entitySchemas: [entity, { ...entity, slug: "other-entity" }],
						},
					});
					yield* (yield* DatabaseSession).run((db) =>
						db
							.update(tables.sandboxProvider)
							.set({ rootEntitySchemaSlug: "other-entity" })
							.where(eq(tables.sandboxProvider.pluginId, pluginId)),
					);
					expect(yield* eligibility(providerId)).toEqual({
						active: true,
						listed: false,
						operations: [],
						details: "script_unavailable",
						userSearch: "inactive_provider",
					});
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"withdraws a provider whose root entity schema is not effective",
			() =>
				Effect.gen(function* () {
					const { revisionId, providerId } = yield* installProvider();
					yield* (yield* DatabaseSession).run((db) =>
						db
							.update(tables.definitionEntitySchema)
							.set({ slug: "renamed-entity" })
							.where(eq(tables.definitionEntitySchema.pluginRevisionId, revisionId)),
					);
					expect(yield* eligibility(providerId)).toEqual({
						listed: false,
						active: false,
						operations: [],
						details: "inactive_provider",
						userSearch: "inactive_provider",
					});
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"drops operations whose script kind or provider does not match",
			() =>
				Effect.gen(function* () {
					const { revisionId, providerId } = yield* installProvider();
					const session = yield* DatabaseSession;
					yield* session.run((db) =>
						db
							.update(tables.sandboxScript)
							.set({ providerId: null })
							.where(
								and(
									eq(tables.sandboxScript.pluginRevisionId, revisionId),
									eq(tables.sandboxScript.slug, "fixture-provider.details"),
								),
							),
					);
					yield* session.run((db) =>
						db
							.update(tables.sandboxScript)
							.set({
								metadata: sql`jsonb_set(${tables.sandboxScript.metadata}, '{kind}', '"operation"')`,
							})
							.where(
								and(
									eq(tables.sandboxScript.pluginRevisionId, revisionId),
									eq(tables.sandboxScript.slug, "fixture-provider.search"),
								),
							),
					);
					expect(yield* eligibility(providerId)).toEqual({
						listed: true,
						active: true,
						operations: [],
						details: "script_unavailable",
						userSearch: "script_unavailable",
					});
				}),
			testTimeout,
		);
	});
});

describe("normalized provider definitions", () => {
	type ProviderRow = {
		readonly id: string;
		readonly slug: string;
		readonly user_id: string;
		readonly plugin_id: string;
		readonly plugin_scope: string;
		readonly root_entity_schema_slug: string;
	};
	type OperationRow = {
		readonly user_id: string;
		readonly plugin_id: string;
		readonly operation: string;
		readonly provider_id: string;
		readonly options_schema: unknown;
	};

	const providerViews = Effect.fn(function* () {
		const session = yield* DatabaseSession;
		const users = [owner, other];
		return {
			providers: yield* session.run((db) =>
				db.execute<ProviderRow>(
					sql`select user_id, id, plugin_id, slug, plugin_scope, root_entity_schema_slug from user_sandbox_provider where user_id in ${users}`,
					"objects",
				),
			),
			operations: yield* session.run((db) =>
				db.execute<OperationRow>(
					sql`select user_id, provider_id, plugin_id, operation, options_schema from user_sandbox_provider_operation where user_id in ${users}`,
					"objects",
				),
			),
		};
	});

	const seedProviders = Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const installations = yield* PluginInstallationRepository;
		const original = multiProviderPackage("v1", true);
		const multi = yield* installRevisionPackage(original);
		yield* installRevisionPackage(
			multiProviderPackage("v2", false, original.manifest.metadata.packageId),
		);
		const rootless = yield* installRevisionPackage(revisionPackage("rootless"));
		yield* session.run((db) =>
			db
				.update(tables.definitionEntitySchema)
				.set({ slug: "renamed-entity" })
				.where(eq(tables.definitionEntitySchema.pluginRevisionId, rootless.revisionId)),
		);
		const unready = yield* installRevisionPackage(revisionPackage("unready"));
		yield* installations.updateHealth({
			healthReason: null,
			id: unready.installation.id,
			health: "needs-configuration",
		});
		const privatePlugin = yield* installRevisionPackage(revisionPackage("private"), other);
		const providers = yield* session.run((db) =>
			db
				.select({
					id: tables.sandboxProvider.id,
					slug: tables.sandboxProvider.slug,
					pluginId: tables.sandboxProvider.pluginId,
					rootEntitySchemaSlug: tables.sandboxProvider.rootEntitySchemaSlug,
				})
				.from(tables.sandboxProvider),
		);
		const idOf = (slug: string) => {
			const provider = providers.find((row) => row.slug === slug);
			assert(provider);
			return provider.id;
		};
		const slugOf = (id: string) => providers.find((row) => row.id === id)?.slug;
		return { idOf, multi, slugOf, providers, privatePlugin };
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"exposes declared providers and their mapped operations",
			() =>
				Effect.gen(function* () {
					const { idOf, multi, slugOf, privatePlugin } = yield* seedProviders;
					const { providers, operations } = yield* providerViews();
					expect(
						providers.sort((left, right) =>
							`${left.user_id}:${left.slug}` < `${right.user_id}:${right.slug}` ? -1 : 1,
						),
					).toEqual([
						{
							user_id: owner,
							slug: "multi-provider",
							plugin_scope: "system",
							plugin_id: multi.pluginId,
							id: idOf("multi-provider"),
							root_entity_schema_slug: "multi-entity",
						},
						{
							user_id: owner,
							slug: "multi-second",
							plugin_scope: "system",
							id: idOf("multi-second"),
							plugin_id: multi.pluginId,
							root_entity_schema_slug: "multi-entity",
						},
						{
							user_id: other,
							plugin_scope: "user",
							slug: "private-provider",
							id: idOf("private-provider"),
							plugin_id: privatePlugin.pluginId,
							root_entity_schema_slug: "private-entity",
						},
					]);
					expect(
						operations
							.map(({ user_id, operation, provider_id, options_schema }) => ({
								options_schema,
								operation: `${user_id}:${slugOf(provider_id)}:${operation}`,
							}))
							.sort((left, right) => (left.operation < right.operation ? -1 : 1)),
					).toEqual([
						{ options_schema: null, operation: "owner:multi-provider:details" },
						{ options_schema: null, operation: "owner:multi-provider:resolve" },
						{ options_schema: { fields: {} }, operation: "owner:multi-provider:search" },
						{ options_schema: null, operation: "owner:multi-provider:search-options" },
						{ options_schema: null, operation: "owner:multi-provider:translate" },
						{ options_schema: null, operation: "owner:multi-second:details" },
						{ options_schema: null, operation: "recipient:private-provider:details" },
						{ options_schema: { fields: {} }, operation: "recipient:private-provider:search" },
					]);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"shows a private plugin's provider and operations only to its owner",
			() =>
				Effect.gen(function* () {
					const { privatePlugin } = yield* seedProviders;
					const { providers, operations } = yield* providerViews();
					const usersOf = (
						rows: ReadonlyArray<{ readonly user_id: string; readonly plugin_id: string }>,
					) =>
						rows
							.filter(({ plugin_id }) => plugin_id === privatePlugin.pluginId)
							.map(({ user_id }) => user_id);
					expect(usersOf(providers)).toEqual([other]);
					expect(usersOf(operations)).toEqual([other, other]);
					expect(providers.filter(({ user_id }) => user_id === owner).length).toBe(2);
					expect(operations.filter(({ user_id }) => user_id === owner).length).toBe(6);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"resolves only providers the active system revision declares",
			() =>
				Effect.gen(function* () {
					const runtime = yield* PluginRuntimeResolver;
					const { idOf, providers } = yield* seedProviders;
					const active: Array<string> = [];
					const authorized: Array<string> = [];
					for (const provider of providers) {
						const providerId = SandboxProviderId.make(provider.id);
						if (yield* runtime.findActiveProviderById(providerId)) {
							active.push(provider.id);
						}
						if (
							yield* runtime.findAuthorizedSchemaProviderById({
								providerId,
								entitySchema: {
									owner: definitionOwner(provider.pluginId),
									slug: EntitySchemaSlug.make(provider.rootEntitySchemaSlug),
								},
							})
						) {
							authorized.push(provider.id);
						}
					}
					const expected = [
						idOf("multi-provider"),
						idOf("multi-second"),
						idOf("unready-provider"),
					].sort();
					expect(active.sort()).toEqual(expected);
					expect(authorized.sort()).toEqual(expected);
					expect(providers.map(({ slug }) => slug).sort()).toEqual([
						"multi-provider",
						"multi-retired",
						"multi-second",
						"private-provider",
						"rootless-provider",
						"unready-provider",
					]);
				}),
			testTimeout,
		);
	});
});
