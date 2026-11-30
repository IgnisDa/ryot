import { expect } from "bun:test";

import { fixtureManifest, testPluginPackageId } from "@ryot-app/contract/testing";
import { randomUuid } from "@ryot-app/testing/random";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, inArray, sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { insertPluginRevision } from "#modules/plugins/test-support";
import { postMigrationStatements } from "#platform/db/post-migration";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

type Scope = "user" | "system";

const epoch = new Date(0);

const createWorld = Effect.fn(function* (scope: Scope) {
	const session = yield* DatabaseSession;
	const key = yield* randomUuid;
	const userId = `user-${key}`;
	const pluginId = `plugin-${key}`;
	const packageId = testPluginPackageId();
	const revisionIds = [`revision-a-${key}`, `revision-b-${key}`] as const;
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db
				.insert(tables.user)
				.values({ id: userId, name: userId, email: `${key}@example.test` });
			yield* db
				.insert(tables.plugin)
				.values({
					packageId,
					id: pluginId,
					status: "inactive",
					ownerId: scope === "user" ? userId : null,
				});
			for (const id of revisionIds) {
				yield* insertPluginRevision(db, {
					id,
					pluginId,
					contentHash: id,
					manifest: fixtureManifest(packageId),
				});
			}
			yield* db
				.insert(tables.definitionEntitySchema)
				.values(
					revisionIds.map((pluginRevisionId) => ({
						icon: "box",
						position: 0,
						slug: "root",
						pluginRevisionId,
						mergeIdentityProperties: [],
						propertiesSchema: { fields: {} },
						name: { key: "test.root", namespace: pluginId },
					})),
				);
			yield* db
				.insert(tables.definitionProvider)
				.values(
					revisionIds.map((pluginRevisionId) => ({
						position: 0,
						pluginRevisionId,
						slug: "provider",
						rootEntitySchemaSlug: "root",
					})),
				);
			yield* db
				.insert(tables.sandboxProvider)
				.values({
					pluginId,
					slug: "provider",
					rootEntitySchemaSlug: "root",
					information: { source: "fixture" },
					name: { namespace: pluginId, key: "test.provider" },
				});
			yield* db
				.update(tables.plugin)
				.set({ status: "active", activeRevisionId: revisionIds[0] })
				.where(eq(tables.plugin.id, pluginId));
		}),
	);
	return { key, userId, pluginId, revisionIds, ownerUserId: scope === "user" ? userId : null };
});

type World = Effect.Success<ReturnType<typeof createWorld>>;

const insertUser = Effect.fn(function* (id: string) {
	yield* (yield* DatabaseSession).run((db) =>
		db.insert(tables.user).values({ id, name: id, email: `${id}@example.test` }),
	);
});

const insertConfig = Effect.fn(function* (config: {
	readonly id: string;
	readonly pluginRevisionId: string;
	readonly ownerUserId: null | string;
	readonly pluginInstallationId: null | string;
}) {
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(tables.pluginConfigRevision)
			.values({
				...config,
				configuredKeys: [],
				encryptionKeyId: "key",
				nonce: Buffer.alloc(12),
				payloadFingerprint: config.id,
				encryptedPayload: Buffer.alloc(16),
			}),
	);
});

const install = Effect.fn(function* (world: World, userId: World["userId"] = world.userId) {
	const id = `installation-${yield* randomUuid}`;
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(tables.pluginInstallation)
			.values({ id, userId, health: "ready", isHidden: false, pluginId: world.pluginId }),
	);
	return id;
});

const setPlugin = Effect.fn(function* (
	world: World,
	values: Partial<typeof tables.plugin.$inferInsert>,
) {
	yield* (yield* DatabaseSession).run((db) =>
		db.update(tables.plugin).set(values).where(eq(tables.plugin.id, world.pluginId)),
	);
});

const setInstallation = Effect.fn(function* (
	id: string,
	values: Partial<typeof tables.pluginInstallation.$inferInsert>,
) {
	yield* (yield* DatabaseSession).run((db) =>
		db.update(tables.pluginInstallation).set(values).where(eq(tables.pluginInstallation.id, id)),
	);
});

const installConfigured = Effect.fn(function* (world: World) {
	const installationId = yield* install(world);
	const configId = `config-${world.key}`;
	if (world.ownerUserId === null) {
		yield* insertConfig({
			id: configId,
			ownerUserId: null,
			pluginInstallationId: null,
			pluginRevisionId: world.revisionIds[0],
		});
		yield* setPlugin(world, { environmentConfigRevisionId: configId });
	} else {
		yield* insertConfig({
			id: configId,
			ownerUserId: world.userId,
			pluginInstallationId: installationId,
			pluginRevisionId: world.revisionIds[0],
		});
		yield* setInstallation(installationId, { activeConfigRevisionId: configId });
	}
	return { configId, installationId };
});

const pruneConfig = Effect.fn(function* (id: string) {
	yield* (yield* DatabaseSession).run((db) =>
		db
			.update(tables.pluginConfigRevision)
			.set({ encryptedPayload: null, payloadPrunedAt: epoch })
			.where(eq(tables.pluginConfigRevision.id, id)),
	);
});

/** Rows stored in `user_plugin` that the rule does not resolve, and resolved rows it does not store. */
const storedDifferences = Effect.fn(function* () {
	const { rows } = yield* (yield* DatabaseSession).run((db) =>
		db.execute(sql`(select 'stored' as side, to_jsonb(s) as row from user_plugin s
			except select 'stored', to_jsonb(r) from user_plugin_resolved r)
			union all
			(select 'resolved', to_jsonb(r) from user_plugin_resolved r
			except select 'resolved', to_jsonb(s) from user_plugin s)`),
	);
	return rows;
});

const userPlugins = Effect.fn(function* (userId: string) {
	const plugins = yield* (yield* DefinitionCatalog).userPlugins(userId);
	return plugins
		.map((plugin) => ({
			scope: plugin.scope,
			health: plugin.health,
			isHidden: plugin.isHidden,
			isListed: plugin.isListed,
			pluginId: plugin.pluginId,
			isExecutable: plugin.isExecutable,
			installationId: plugin.installationId,
			configRevisionId: plugin.configRevisionId,
			activeRevisionId: plugin.activeRevisionId,
			isDefinitionEffective: plugin.isDefinitionEffective,
		}))
		.sort((left, right) => left.pluginId.localeCompare(right.pluginId));
});

const sandboxProviderCount = Effect.fn(function* (world: World) {
	const catalogs = yield* DefinitionCatalog;
	const { providers } = yield* catalogs.sandboxProviders(yield* catalogs.forUser(world.userId));
	return providers.filter(({ pluginId }) => pluginId === world.pluginId).length;
});

const pluginEntitySchemaCount = Effect.fn(function* (world: World) {
	const catalog = yield* (yield* DefinitionCatalog).forUser(world.userId);
	return catalog.entitySchemas.filter(({ pluginId }) => pluginId === world.pluginId).length;
});

layer(
	DefinitionCatalog.layer.pipe(
		Layer.provideMerge(isolatedDatabaseLayer("definition_catalog_test")),
	),
)((test) => {
	test.effect(
		"lists an installed system plugin and follows uninstall and reinstall",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("system");
				const { configId, installationId } = yield* installConfigured(world);
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toEqual([
					{
						installationId,
						isListed: true,
						health: "ready",
						isHidden: false,
						scope: "system",
						isExecutable: true,
						pluginId: world.pluginId,
						configRevisionId: configId,
						isDefinitionEffective: true,
						activeRevisionId: world.revisionIds[0],
					},
				]);
				expect(yield* sandboxProviderCount(world)).toBe(1);

				yield* setInstallation(installationId, { uninstalledAt: epoch });
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toEqual([]);
				expect(yield* pluginEntitySchemaCount(world)).toBe(0);

				yield* setInstallation(installationId, { uninstalledAt: null });
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{ installationId, isExecutable: true },
				]);
				expect(yield* pluginEntitySchemaCount(world)).toBe(1);
			}),
		testTimeout,
	);

	test.effect(
		"follows visibility and health",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("system");
				const { installationId } = yield* installConfigured(world);

				yield* setInstallation(installationId, { isHidden: true });
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{ isHidden: true, isListed: true, isExecutable: false, isDefinitionEffective: false },
				]);

				yield* setInstallation(installationId, { isHidden: false, health: "installing" });
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{
						isListed: true,
						isExecutable: false,
						health: "installing",
						isDefinitionEffective: true,
					},
				]);

				yield* setInstallation(installationId, {
					health: "incompatible",
					incompatibilityReason: "package-identity-conflict",
				});
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{ isListed: false, isExecutable: false, health: "incompatible" },
				]);
				expect(yield* pluginEntitySchemaCount(world)).toBe(0);
				expect(yield* sandboxProviderCount(world)).toBe(0);
			}),
		testTimeout,
	);

	test.effect(
		"follows revision and installation configuration activation for a user plugin",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("user");
				const { configId, installationId } = yield* installConfigured(world);
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{ scope: "user", isExecutable: true, configRevisionId: configId },
				]);

				yield* setPlugin(world, { activeRevisionId: world.revisionIds[1] });
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{
						isExecutable: false,
						configRevisionId: configId,
						activeRevisionId: world.revisionIds[1],
					},
				]);
				expect(yield* sandboxProviderCount(world)).toBe(0);

				const nextConfigId = `config-next-${world.key}`;
				yield* insertConfig({
					id: nextConfigId,
					ownerUserId: world.userId,
					pluginInstallationId: installationId,
					pluginRevisionId: world.revisionIds[1],
				});
				yield* setInstallation(installationId, { activeConfigRevisionId: nextConfigId });
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{ isExecutable: true, configRevisionId: nextConfigId },
				]);
				expect(yield* sandboxProviderCount(world)).toBe(1);
			}),
		testTimeout,
	);

	test.effect(
		"follows environment configuration activation for a system plugin",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("system");
				yield* install(world);
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{ isExecutable: false, configRevisionId: null },
				]);

				const configId = `config-${world.key}`;
				yield* insertConfig({
					id: configId,
					ownerUserId: null,
					pluginInstallationId: null,
					pluginRevisionId: world.revisionIds[1],
				});
				yield* setPlugin(world, {
					environmentConfigRevisionId: configId,
					activeRevisionId: world.revisionIds[1],
				});
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{
						isExecutable: true,
						configRevisionId: configId,
						activeRevisionId: world.revisionIds[1],
					},
				]);

				yield* setPlugin(world, { environmentConfigRevisionId: null });
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{ isExecutable: false, configRevisionId: null },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"drops the row while the plugin is not active",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("system");
				yield* installConfigured(world);
				yield* setPlugin(world, { status: "inactive" });
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toEqual([]);
				expect(yield* sandboxProviderCount(world)).toBe(0);
				yield* setPlugin(world, { status: "active" });
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([{ isExecutable: true }]);
			}),
		testTimeout,
	);

	for (const scope of ["user", "system"] as const) {
		test.effect(
			`stops executing a ${scope} plugin whose configuration payload is pruned`,
			() =>
				Effect.gen(function* () {
					const world = yield* createWorld(scope);
					const { configId } = yield* installConfigured(world);
					expect(yield* sandboxProviderCount(world)).toBe(1);
					yield* pruneConfig(configId);
					expect(yield* storedDifferences()).toEqual([]);
					expect(yield* userPlugins(world.userId)).toMatchObject([
						{ isExecutable: false, configRevisionId: configId },
					]);
					expect(yield* sandboxProviderCount(world)).toBe(0);
				}),
			testTimeout,
		);
	}

	test.effect(
		"drops the rows of a deleted plugin and a deleted user",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("system");
				const other = `other-${world.key}`;
				yield* insertUser(other);
				yield* installConfigured(world);
				yield* install(world, other);
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(other)).toMatchObject([{ pluginId: world.pluginId }]);

				yield* (yield* DatabaseSession).run((db) =>
					db.delete(tables.user).where(eq(tables.user.id, other)),
				);
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(other)).toEqual([]);

				yield* (yield* DatabaseSession).run((db) =>
					db.delete(tables.plugin).where(eq(tables.plugin.id, world.pluginId)),
				);
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"stores installations provisioned for several users in one statement",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("system");
				const users = [`first-${world.key}`, `second-${world.key}`];
				for (const userId of users) {
					yield* insertUser(userId);
				}
				yield* (yield* DatabaseSession).run((db) =>
					db
						.insert(tables.pluginInstallation)
						.values(
							users.map((userId, sortOrder) => ({
								userId,
								sortOrder,
								pluginId: world.pluginId,
								health: "installing" as const,
							})),
						),
				);
				for (const userId of users) {
					expect(yield* storedDifferences()).toEqual([]);
					expect(yield* userPlugins(userId)).toMatchObject([
						{ isExecutable: false, health: "installing", isDefinitionEffective: true },
					]);
				}
				yield* (yield* DatabaseSession).run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ health: "ready" })
						.where(inArray(tables.pluginInstallation.userId, users)),
				);
				for (const userId of users) {
					expect(yield* storedDifferences()).toEqual([]);
					expect(yield* userPlugins(userId)).toMatchObject([{ health: "ready" }]);
				}
			}),
		testTimeout,
	);

	test.effect(
		"repairs stored rows when the post-migration statements run at boot",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("system");
				const { installationId } = yield* installConfigured(world);
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					db
						.update(tables.userPlugin)
						.set({ sortOrder: 7, isExecutable: false })
						.where(eq(tables.userPlugin.installationId, installationId)),
				);
				expect(yield* storedDifferences()).toHaveLength(2);
				for (const statement of postMigrationStatements) {
					yield* session.run((db) => db.execute(sql.raw(statement)));
				}
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(world.userId)).toMatchObject([
					{ installationId, isExecutable: true },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"never lists another user's private plugin",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("user");
				const intruder = `intruder-${world.key}`;
				yield* insertUser(intruder);
				yield* install(world, intruder);
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* userPlugins(intruder)).toEqual([]);
			}),
		testTimeout,
	);
});
