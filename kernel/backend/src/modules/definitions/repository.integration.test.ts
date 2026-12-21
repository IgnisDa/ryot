import { describe, expect } from "bun:test";

import { definitionKey, definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import {
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Effect, Exit } from "effect";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import type { NormalizedPlugin } from "#modules/plugins/packages/types";
import {
	persistPluginPackage,
	setEnvironmentConfigRevision,
} from "#modules/plugins/store.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { DefinitionCatalog } from "./catalog";
import { DefinitionRepository } from "./repository";
import { seedKernelDefinitions } from "./test-support";

const owner = UserId.make("owner");
const effective = { listed: false } as const;
const listed = { listed: true } as const;

const setInstallation = Effect.fn(function* (
	installationId: string,
	patch: Partial<typeof tables.pluginInstallation.$inferInsert>,
) {
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		db
			.update(tables.pluginInstallation)
			.set(patch)
			.where(eq(tables.pluginInstallation.id, installationId)),
	);
});

const userPlugin = Effect.fn(function* (pluginId: string) {
	return (yield* (yield* DefinitionCatalog).userPlugins(owner)).find(
		(plugin) => plugin.pluginId === pluginId,
	);
});

const globalPlugin = Effect.fn(function* (pluginId: string) {
	return (yield* (yield* DefinitionCatalog).globalPlugins()).find(
		(plugin) => plugin.pluginId === pluginId,
	);
});

const entitySlugs = Effect.fn(function* (options: { readonly listed: boolean }) {
	const definitions = yield* DefinitionRepository;
	return Object.values((yield* definitions.getUserSnapshot(owner, options)).entitySchemas)
		.map(({ slug }) => slug)
		.sort();
});

const linkedTo = (packageValue: NormalizedPlugin, targetEntitySchemaSlug: string) => ({
	...packageValue,
	manifest: {
		...packageValue.manifest,
		relationshipSchemas: packageValue.manifest.relationshipSchemas.map((relationship) => ({
			...relationship,
			targetEntitySchemaSlug,
		})),
	},
});

const relationshipSchema = (slug: string, source: string, target: string) => ({
	slug,
	name: { key: `test.${slug}` },
	sourceEntitySchemaSlug: source,
	targetEntitySchemaSlug: target,
	propertiesSchema: { fields: {} },
});

const withRelationshipSchemas = (
	packageValue: NormalizedPlugin,
	relationshipSchemas: NormalizedPlugin["manifest"]["relationshipSchemas"],
) => {
	const entity = packageValue.manifest.entitySchemas[0];
	assert(entity);
	const manifestEntitySlugs = new Set(packageValue.manifest.entitySchemas.map(({ slug }) => slug));
	const endpointSlugs = new Set(
		relationshipSchemas
			.flatMap(({ sourceEntitySchemaSlug, targetEntitySchemaSlug }) => [
				sourceEntitySchemaSlug,
				targetEntitySchemaSlug,
			])
			.filter((slug): slug is string => slug !== null),
	);
	const additionalEntitySchemas = Array.from(
		[...endpointSlugs].filter((slug) => !manifestEntitySlugs.has(slug)),
		(slug) => ({ ...entity, slug }),
	);

	return {
		...packageValue,
		manifest: {
			...packageValue.manifest,
			relationshipSchemas,
			entitySchemas: [...packageValue.manifest.entitySchemas, ...additionalEntitySchemas],
		},
	};
};

const withoutSignalAndSavedViewDefinitions = (packageValue: NormalizedPlugin) => ({
	...packageValue,
	manifest: { ...packageValue.manifest, hooks: [], savedViews: [], signalSchemas: [] },
});

describe("definition views", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"finds only requested owner-qualified global relationship schemas",
			() =>
				Effect.gen(function* () {
					const definitions = yield* DefinitionRepository;
					const kernel = kernelDefinitionSource();
					yield* seedKernelDefinitions({
						...kernel,
						relationshipSchemas: [
							{
								...relationshipSchema("kernel-pair", "shared-source", "shared-target"),
								pluginId: null,
							},
							{
								...relationshipSchema("kernel-other-target", "shared-source", "other-target"),
								pluginId: null,
							},
						],
					});
					const alpha = yield* installRevisionPackage(
						withRelationshipSchemas(
							revisionPackage("alpha", "v1", undefined, PluginPackageId.make("test/alpha")),
							[relationshipSchema("alpha-pair", "shared-source", "shared-target")],
						),
					);
					const beta = yield* installRevisionPackage(
						withRelationshipSchemas(
							revisionPackage("beta", "v1", undefined, PluginPackageId.make("test/beta")),
							[relationshipSchema("beta-pair", "shared-source", "shared-target")],
						),
					);

					const found = yield* definitions.findGlobalRelationshipSchemas([
						{ slug: "beta-pair", owner: definitionOwner(beta.pluginId) },
						{ slug: "kernel-other-target", owner: definitionOwner(null) },
						{ slug: "alpha-pair", owner: definitionOwner(alpha.pluginId) },
						{ slug: "beta-pair", owner: definitionOwner(alpha.pluginId) },
					]);
					expect(new Set(Object.keys(found))).toEqual(
						new Set([
							definitionKey("relationship", definitionOwner(beta.pluginId), "beta-pair"),
							definitionKey("relationship", definitionOwner(null), "kernel-other-target"),
							definitionKey("relationship", definitionOwner(alpha.pluginId), "alpha-pair"),
						]),
					);
				}),
			testTimeout,
		);

		test.effect(
			"reads pinned relationship schemas in declaration order",
			() =>
				Effect.gen(function* () {
					const definitions = yield* DefinitionRepository;
					yield* seedKernelDefinitions();
					const installed = yield* installRevisionPackage(
						withRelationshipSchemas(
							revisionPackage("ordered", "v1", undefined, PluginPackageId.make("test/ordered")),
							[
								relationshipSchema("z-link", "shared-source", "shared-target"),
								relationshipSchema("a-link", "shared-source", "shared-target"),
							],
						),
					);
					const session = yield* DatabaseSession;
					for (const [from, to] of [
						["z-link", "z-link-moved"],
						["z-link-moved", "z-link"],
					] as const) {
						yield* session.run((db) =>
							db
								.update(tables.definitionRelationshipSchema)
								.set({ slug: to })
								.where(
									and(
										eq(tables.definitionRelationshipSchema.pluginRevisionId, installed.revisionId),
										eq(tables.definitionRelationshipSchema.slug, from),
									),
								),
						);
					}

					const snapshot = yield* definitions.getSnapshotForContext(
						{
							pluginId: PluginId.make(installed.pluginId),
							pluginRevisionId: PluginRevisionId.make(installed.revisionId),
						},
						owner,
					);
					expect(
						Object.values(snapshot.relationshipSchemas)
							.filter(({ pluginId }) => pluginId === installed.pluginId)
							.map(({ slug }) => slug),
					).toEqual(["z-link", "a-link"]);
				}),
			testTimeout,
		);

		test.effect(
			"round-trips relationship user write policy through revision and definitions",
			() =>
				Effect.gen(function* () {
					const definitions = yield* DefinitionRepository;
					yield* seedKernelDefinitions();
					const installed = yield* installRevisionPackage(
						withRelationshipSchemas(
							revisionPackage("policy", "v1", "policy-entity", PluginPackageId.make("test/policy")),
							[
								{
									...relationshipSchema("policy-link", "policy-entity", "policy-entity"),
									userWritePolicy: "source-owner",
								},
								relationshipSchema("annotation-link", "policy-entity", "policy-entity"),
							],
						),
					);
					const relationshipKey = definitionKey(
						"relationship",
						definitionOwner(installed.pluginId),
						"policy-link",
					);
					const annotationRelationshipKey = definitionKey(
						"relationship",
						definitionOwner(installed.pluginId),
						"annotation-link",
					);

					const revisionDeclaration = yield* definitions.findRevisionDeclaration({
						slug: "policy-link",
						kind: "relationship",
						revisionId: installed.revisionId,
					});
					expect(revisionDeclaration?.userWritePolicy).toBe("source-owner");
					const annotationRevisionDeclaration = yield* definitions.findRevisionDeclaration({
						kind: "relationship",
						slug: "annotation-link",
						revisionId: installed.revisionId,
					});
					assert(annotationRevisionDeclaration);
					expect(annotationRevisionDeclaration).not.toHaveProperty("userWritePolicy");

					const globalSnapshot = yield* definitions.getGlobalSnapshot;
					const userSnapshot = yield* definitions.getUserSnapshot(owner, effective);
					for (const snapshot of [globalSnapshot, userSnapshot]) {
						expect(snapshot.relationshipSchemas[relationshipKey]?.userWritePolicy).toBe(
							"source-owner",
						);
						const annotationRelationship = snapshot.relationshipSchemas[annotationRelationshipKey];
						assert(annotationRelationship);
						expect(annotationRelationship).not.toHaveProperty("userWritePolicy");
					}
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"reads the global and effective entity relationship catalogs without signals or saved views",
			() =>
				Effect.gen(function* () {
					const definitions = yield* DefinitionRepository;
					const kernel = kernelDefinitionSource();
					yield* seedKernelDefinitions({ ...kernel, savedViews: [], signalSchemas: [] });
					const system = yield* installRevisionPackage(
						withoutSignalAndSavedViewDefinitions(revisionPackage("system")),
					);
					const privatePlugin = yield* installRevisionPackage(
						withoutSignalAndSavedViewDefinitions(revisionPackage("private")),
						owner,
					);
					const hiddenPlugin = yield* installRevisionPackage(
						withoutSignalAndSavedViewDefinitions(revisionPackage("hidden")),
						owner,
					);
					yield* setInstallation(hiddenPlugin.installation.id, { isHidden: true });

					const globalDefinitions = yield* definitions.getGlobalEntityRelationshipDefinitions;
					const userDefinitions = yield* definitions.getUserEntityRelationshipDefinitions(owner);
					const globalEntities = [
						definitionKey("entity", definitionOwner(null), "collection"),
						definitionKey("entity", definitionOwner(system.pluginId), "system-entity"),
					];
					const globalRelationships = [
						definitionKey("relationship", definitionOwner(null), "member-of"),
						definitionKey("relationship", definitionOwner(system.pluginId), "system-link"),
					];
					expect(new Set(Object.keys(globalDefinitions.entitySchemas))).toEqual(
						new Set(globalEntities),
					);
					expect(new Set(Object.keys(globalDefinitions.relationshipSchemas))).toEqual(
						new Set(globalRelationships),
					);
					expect(new Set(Object.keys(userDefinitions.entitySchemas))).toEqual(
						new Set([
							...globalEntities,
							definitionKey("entity", definitionOwner(privatePlugin.pluginId), "private-entity"),
						]),
					);
					expect(new Set(Object.keys(userDefinitions.relationshipSchemas))).toEqual(
						new Set([
							...globalRelationships,
							definitionKey(
								"relationship",
								definitionOwner(privatePlugin.pluginId),
								"private-link",
							),
						]),
					);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"keeps same-named private definitions independent from the global system set",
			() =>
				Effect.gen(function* () {
					const definitions = yield* DefinitionRepository;
					yield* seedKernelDefinitions();
					const system = yield* installRevisionPackage(revisionPackage());
					const privatePlugin = yield* installRevisionPackage(
						revisionPackage("private", "v1", "fixture-entity"),
						owner,
					);

					const snapshot = yield* definitions.getUserSnapshot(owner, effective);
					expect(
						snapshot.entitySchemas[
							definitionKey("entity", definitionOwner(system.pluginId), "fixture-entity")
						]?.pluginId,
					).toBe(system.pluginId);
					expect(
						snapshot.entitySchemas[
							definitionKey("entity", definitionOwner(privatePlugin.pluginId), "fixture-entity")
						]?.pluginId,
					).toBe(privatePlugin.pluginId);

					yield* setInstallation(system.installation.id, { isHidden: true });
					const hidden = yield* definitions.getUserSnapshot(owner, effective);
					expect(
						hidden.entitySchemas[
							definitionKey("entity", definitionOwner(system.pluginId), "fixture-entity")
						],
					).toBeUndefined();
					expect(
						hidden.entitySchemas[
							definitionKey("entity", definitionOwner(privatePlugin.pluginId), "fixture-entity")
						],
					).toBeDefined();
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"separates listed from effective installations",
			() =>
				Effect.gen(function* () {
					const system = yield* installRevisionPackage(revisionPackage());
					const installing = yield* installRevisionPackage(revisionPackage("alpha"), owner);
					const hidden = yield* installRevisionPackage(revisionPackage("beta"), owner);
					const incompatible = yield* installRevisionPackage(revisionPackage("gamma"), owner);
					yield* setInstallation(system.installation.id, { health: "installing" });
					yield* setInstallation(installing.installation.id, { health: "installing" });
					yield* setInstallation(hidden.installation.id, { isHidden: true });
					yield* setInstallation(incompatible.installation.id, { health: "incompatible" });

					expect(yield* entitySlugs(listed)).toEqual([
						"alpha-entity",
						"beta-entity",
						"fixture-entity",
					]);
					expect(yield* entitySlugs(effective)).toEqual(["fixture-entity"]);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"drops private relationships whose endpoints are not available",
			() =>
				Effect.gen(function* () {
					const definitions = yield* DefinitionRepository;
					const alpha = yield* installRevisionPackage(revisionPackage("alpha"), owner);
					yield* installRevisionPackage(linkedTo(revisionPackage("beta"), "alpha-entity"), owner);
					yield* setInstallation(alpha.installation.id, { health: "installing" });

					const relationshipSlugs = (options: { readonly listed: boolean }) =>
						definitions.getUserSnapshot(owner, options).pipe(
							Effect.map((snapshot) =>
								Object.values(snapshot.relationshipSchemas)
									.map(({ slug }) => slug)
									.sort(),
							),
						);
					expect(yield* relationshipSlugs(listed)).toEqual(["alpha-link"]);
					expect(yield* relationshipSlugs(effective)).toEqual([]);
					expect(yield* entitySlugs(effective)).toEqual(["beta-entity"]);

					yield* setInstallation(alpha.installation.id, { health: "incompatible" });
					expect(yield* relationshipSlugs(listed)).toEqual([]);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"clears the system configuration pin on upgrade and rejects the old pin",
			() =>
				Effect.gen(function* () {
					const systemPackage = revisionPackage();
					const system = yield* installRevisionPackage(systemPackage);
					expect((yield* userPlugin(system.pluginId))?.isExecutable).toBe(true);

					const pinned = yield* globalPlugin(system.pluginId);
					assert(pinned?.configRevisionId);
					yield* persistPluginPackage(
						revisionPackage(
							"fixture",
							"v2",
							"fixture-entity",
							systemPackage.manifest.metadata.packageId,
						),
						{ ownerId: null, scope: "system", pluginId: PluginId.make(system.pluginId) },
					);
					expect(yield* globalPlugin(system.pluginId)).toMatchObject({
						isExecutable: false,
						configRevisionId: null,
					});
					expect((yield* userPlugin(system.pluginId))?.isExecutable).toBe(false);

					const exit = yield* Effect.exit(
						setEnvironmentConfigRevision(system.pluginId, pinned.configRevisionId),
					);
					expect(Exit.isFailure(exit)).toBe(true);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"upserts kernel definitions by slug and prunes removed rows",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const definitions = yield* DefinitionRepository;
					const source = kernelDefinitionSource();
					yield* seedKernelDefinitions(source);
					const kernelEntities = () =>
						session.run((db) =>
							db
								.select({
									id: tables.definitionEntitySchema.id,
									name: tables.definitionEntitySchema.name,
								})
								.from(tables.definitionEntitySchema)
								.where(isNull(tables.definitionEntitySchema.pluginRevisionId)),
						);
					const [seeded] = yield* kernelEntities();
					assert(seeded);

					const [collection] = source.entitySchemas;
					assert(collection);
					yield* seedKernelDefinitions({
						...source,
						relationshipSchemas: [],
						entitySchemas: [
							{
								...collection,
								name: { key: "test.renamed" },
								eventSchemas: collection.eventSchemas.filter(({ slug }) => slug !== "review"),
							},
						],
					});

					expect(yield* kernelEntities()).toEqual([
						{ id: seeded.id, name: { namespace: "kernel", key: "test.renamed" } },
					]);
					const snapshot = yield* definitions.getUserSnapshot(UserId.make("recipient"), effective);
					expect(snapshot.relationshipSchemas).toEqual({});
					expect(
						Object.keys(
							snapshot.entitySchemas[definitionKey("entity", definitionOwner(null), "collection")]
								?.eventSchemas ?? {},
						),
					).toEqual(["add-entity-to-collection", "remove-entity-from-collection"]);
					expect(yield* definitions.readKernelSource).toMatchObject({ relationshipSchemas: [] });
				}),
			testTimeout,
		);
	});
});

const integration = (slug: string) => ({
	slug,
	name: { key: `test.${slug}` },
	settingsSchema: { fields: {} },
	description: { key: `test.${slug}-description` },
});

describe("integration provider plans", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"stores a declared plan and a null plan for a planless provider",
			() =>
				Effect.gen(function* () {
					const value = revisionPackage("integrations");
					const executableDependencies = [
						{
							kind: "workflow" as const,
							slug: "integrations-flow",
							selection: { key: "remote", id: "collector", stage: "settings" as const },
						},
					];
					yield* installRevisionPackage({
						...value,
						scripts: value.scripts.map((script) =>
							script.slug === "integrations.task"
								? Object.assign({}, script, {
										metadata: Object.assign({}, script.metadata, { executableDependencies }),
									})
								: script,
						),
						manifest: {
							...value.manifest,
							scripts: value.manifest.scripts.map((script) =>
								script.slug === "integrations.task"
									? Object.assign({}, script, { executableDependencies })
									: script,
							),
							integrationProviders: [
								{
									...integration("with-plan"),
									lot: "yank",
									scriptSlug: "integrations.task",
									plan: { selections: { collector: { value: "remote" } } },
								},
								{
									...integration("without-plan"),
									lot: "sink",
									scriptSlug: "integrations.workflow",
								},
							],
						},
					});
					const rows = yield* (yield* DatabaseSession).run((db) =>
						db.execute(
							sql`select slug, plan from user_integration_provider where user_id = ${owner} and plugin_id is not null order by slug`,
							"objects",
						),
					);
					expect(rows).toEqual([
						{ slug: "with-plan", plan: { selections: { collector: { value: "remote" } } } },
						{ plan: null, slug: "without-plan" },
					]);
				}),
			testTimeout,
		);
	});
});
