import { expect } from "bun:test";

import { fixtureManifest, testPluginPackageId } from "@ryot-app/contract/testing";
import { assert } from "@ryot-app/testing/assert";
import { randomUuid } from "@ryot-app/testing/random";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { compareCodeUnits } from "@ryot-app/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, inArray, sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { insertPluginRevision } from "#modules/plugins/test-support";
import { postMigrationStatements, preMigrationStatements } from "#platform/db/post-migration";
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
		.sort((left, right) => compareCodeUnits(left.pluginId, right.pluginId));
});

const sandboxProviderCount = Effect.fn(function* (world: World) {
	const { rows } = yield* (yield* DatabaseSession).run((db) =>
		db.execute(
			sql`select from user_sandbox_provider where user_id = ${world.userId} and plugin_id = ${world.pluginId}`,
		),
	);
	return rows.length;
});

const pluginEntitySchemaCount = Effect.fn(function* (world: World) {
	const catalog = yield* (yield* DefinitionCatalog).forUser(world.userId);
	return catalog.entitySchemas.filter(({ pluginId }) => pluginId === world.pluginId).length;
});

/** Definitions of every catalog relation in a revision, or in the kernel when it is null. */
const insertDefinitions = Effect.fn(function* (
	revisionId: null | string,
	key: string,
	provider?: { readonly id: string },
) {
	const session = yield* DatabaseSession;
	const id = (name: string) => `${name}-${revisionId ?? "kernel"}-${key}`;
	const slug = (name: string) => (revisionId === null ? `${name}-${key}` : name);
	const name = `'{"key":"test.name"}'::jsonb`;
	const revision = revisionId === null ? sql`null` : sql`${revisionId}`;
	const entity = revisionId === null ? id("root") : null;
	yield* session.run((db) =>
		Effect.gen(function* () {
			if (entity !== null) {
				yield* db.execute(sql`insert into definition_entity_schema (id, slug, position, name, icon, merge_identity_properties, properties_schema)
					values (${entity}, ${slug("root")}, 0, ${sql.raw(name)}, 'box', '{}', '{"fields":{}}')`);
			}
			yield* db.execute(sql`insert into definition_event_schema (id, slug, position, name, properties_schema, entity_schema_id)
				select ${id("event")}, ${slug("event")}, 0, ${sql.raw(name)}, '{"fields":{}}', e.id
				from definition_entity_schema e where e.plugin_revision_id is not distinct from ${revision} and e.slug = ${slug("root")}`);
			yield* db.execute(sql`insert into definition_relationship_schema (id, slug, position, name, properties_schema, source_entity_schema_slug, plugin_revision_id)
				values (${id("declared")}, ${slug("declared")}, 0, ${sql.raw(name)}, '{"fields":{}}', ${slug("root")}, ${revision}),
					(${id("undeclared")}, ${slug("undeclared")}, 1, ${sql.raw(name)}, '{"fields":{}}', 'ghost', ${revision})`);
			yield* db.execute(sql`insert into definition_signal_schema (id, slug, position, name, properties_schema, notification_hook_slug, catalog_state, audience_policy, plugin_revision_id)
				values (${id("actor")}, ${slug("actor")}, 0, ${sql.raw(name)}, '{"fields":{}}', 'hook', 'active', '{"kind":"actor"}', ${revision}),
					(${id("related")}, ${slug("related")}, 1, ${sql.raw(name)}, '{"fields":{}}', 'hook', 'active',
						jsonb_build_object('kind', 'related_users', 'subjectSide', 'source', 'relationshipSchemaSlug', ${slug("declared")}::text), ${revision}),
					(${id("orphan")}, ${slug("orphan")}, 2, ${sql.raw(name)}, '{"fields":{}}', 'hook', 'active',
						jsonb_build_object('kind', 'related_users', 'subjectSide', 'source', 'relationshipSchemaSlug', ${slug("undeclared")}::text), ${revision})`);
			yield* db.execute(sql`insert into definition_saved_view (id, slug, position, name, icon, sort_order, settings, renderer, plugin_revision_id)
				values (${id("view")}, ${slug("view")}, 0, ${sql.raw(name)}, 'box', 3, '{}', '{"kind":"kernel","name":"entity-browser"}', ${revision})`);
			if (revisionId === null || provider === undefined) {
				return;
			}
			yield* db.execute(sql`insert into definition_calendar_source (id, slug, position, name, icon, start_at, query, subject, precision, plugin_revision_id)
				values (${id("calendar")}, 'calendar', 0, ${sql.raw(name)}, 'box', 'start', '{}', '{}', 'date', ${revisionId})`);
			yield* db.execute(sql`insert into sandbox_script (id, slug, name, content_hash, compiled_code, metadata, provider_id, plugin_revision_id)
				values (${id("script")}, 'search', 'search', ${id("script")}, '', '{"kind":"provider","providerOperations":["details","search"]}', ${provider.id}, ${revisionId})`);
			yield* db.execute(sql`insert into definition_provider_operation (plugin_revision_id, provider_slug, operation, script_slug, options_schema)
				values (${revisionId}, 'provider', 'search', 'search', '{"fields":{}}')`);
			yield* db.execute(sql`insert into definition_import_source (id, slug, position, name, description, workflow_slug, workflow_script_slug, input_schema, required_plugin_config_keys, plugin_revision_id)
				values (${id("import")}, 'import', 0, ${sql.raw(name)}, ${sql.raw(name)}, 'import', 'search', '{"fields":{}}', '{}', ${revisionId})`);
			yield* db.execute(sql`insert into definition_integration_provider (id, slug, position, name, description, lot, script_slug, settings_schema, plugin_revision_id)
				values (${id("integration")}, 'integration', 0, ${sql.raw(name)}, ${sql.raw(name)}, 'yank', 'search', '{"fields":{}}', ${revisionId})`);
		}),
	);
});

const sorted = (rows: ReadonlyArray<object>) => rows.map(stableStringify).sort();

const definitionKeyColumns = `id, user_id as "userId", plugin_id as "pluginId", is_effective as "isEffective"`;

const definitionKeys = (
	userId: string,
	rows: ReadonlyArray<{
		readonly id: string;
		readonly isEffective: boolean;
		readonly pluginId: null | string;
	}>,
) =>
	rows.map((row) => ({ userId, id: row.id, pluginId: row.pluginId, isEffective: row.isEffective }));

const viewRows = Effect.fn(function* (
	relation: string,
	columns: string,
	userIds: ReadonlyArray<string>,
) {
	const { rows } = yield* (yield* DatabaseSession).run((db) =>
		db.execute(
			sql`select ${sql.raw(columns)} from ${sql.identifier(relation)} where user_id in ${userIds}`,
		),
	);
	return sorted(rows);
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
		"drops the catalog views and their triggers for schema migrations and restores them after",
		() =>
			Effect.gen(function* () {
				const world = yield* createWorld("system");
				const { installationId } = yield* installConfigured(world);
				const session = yield* DatabaseSession;
				const relations = session.run((db) =>
					db.execute(
						sql`select to_regclass('user_entity_schema')::text as view, to_regclass('user_plugin_resolved')::text as rule`,
						"objects",
					),
				);
				for (const statement of preMigrationStatements) {
					yield* session.run((db) => db.execute(sql.raw(statement)));
				}
				const storedSortOrder = session.run((db) =>
					db
						.select({ sortOrder: tables.userPlugin.sortOrder })
						.from(tables.userPlugin)
						.where(eq(tables.userPlugin.installationId, installationId)),
				);
				expect(yield* relations).toEqual([{ view: null, rule: null }]);
				yield* setInstallation(installationId, { sortOrder: 5 });
				expect(yield* storedSortOrder).toEqual([{ sortOrder: 0 }]);
				for (const statement of postMigrationStatements) {
					yield* session.run((db) => db.execute(sql.raw(statement)));
				}
				expect(yield* relations).toEqual([
					{ view: "user_entity_schema", rule: "user_plugin_resolved" },
				]);
				expect(yield* storedSortOrder).toEqual([{ sortOrder: 5 }]);
				yield* setInstallation(installationId, { sortOrder: 6 });
				expect(yield* storedSortOrder).toEqual([{ sortOrder: 6 }]);
				expect(yield* storedDifferences()).toEqual([]);
				expect(yield* sandboxProviderCount(world)).toBe(1);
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
	test.effect(
		"catalog views hold the definitions the in-memory catalog resolves and every executable declaration",
		() =>
			Effect.gen(function* () {
				const catalogs = yield* DefinitionCatalog;
				const session = yield* DatabaseSession;
				const system = yield* createWorld("system");
				const owned = yield* createWorld("user");
				const providerOf = Effect.fn(function* (world: World) {
					const [provider] = yield* session.run((db) =>
						db
							.select({ id: tables.sandboxProvider.id })
							.from(tables.sandboxProvider)
							.where(eq(tables.sandboxProvider.pluginId, world.pluginId)),
					);
					assert(provider);
					return provider;
				});
				const systemProvider = yield* providerOf(system);
				const ownedProvider = yield* providerOf(owned);
				yield* insertDefinitions(null, system.key);
				yield* insertDefinitions(system.revisionIds[0], system.key, systemProvider);
				yield* insertDefinitions(owned.revisionIds[0], owned.key, ownedProvider);
				yield* catalogs.replaceKernel;
				const disabled = `disabled-${system.key}`;
				const uninstalled = `uninstalled-${system.key}`;
				yield* insertUser(disabled);
				yield* insertUser(uninstalled);
				yield* session.run((db) =>
					db.update(tables.user).set({ disabledAt: epoch }).where(eq(tables.user.id, disabled)),
				);
				const systemInstallation = (yield* installConfigured(system)).installationId;
				const sharedInstallation = yield* install(system, owned.userId);
				yield* setInstallation(yield* install(system, disabled), { health: "installing" });
				const ownedInstallation = (yield* installConfigured(owned)).installationId;
				const users = [system.userId, owned.userId, disabled, uninstalled];
				const resolved = yield* Effect.forEach(users, (userId) =>
					Effect.map(catalogs.forUser(userId), (catalog) => ({ userId, catalog })),
				);
				const expected = (
					rows: (
						userId: string,
						catalog: (typeof resolved)[number]["catalog"],
					) => ReadonlyArray<object>,
				) => sorted(resolved.flatMap(({ userId, catalog }) => rows(userId, catalog)));
				expect(yield* viewRows("user_entity_schema", definitionKeyColumns, users)).toEqual(
					expected((userId, catalog) => definitionKeys(userId, catalog.entitySchemas)),
				);
				expect(yield* viewRows("user_event_schema", definitionKeyColumns, users)).toEqual(
					expected((userId, catalog) => definitionKeys(userId, catalog.eventSchemas)),
				);
				expect(yield* viewRows("user_relationship_schema", definitionKeyColumns, users)).toEqual(
					expected((userId, catalog) => definitionKeys(userId, catalog.relationshipSchemas)),
				);
				expect(yield* viewRows("user_signal_schema", definitionKeyColumns, users)).toEqual(
					expected((userId, catalog) => definitionKeys(userId, catalog.signalSchemas)),
				);
				expect(
					yield* viewRows("user_calendar_source_effective", definitionKeyColumns, users),
				).toEqual(expected((userId, catalog) => definitionKeys(userId, catalog.calendarSources)));
				expect(
					yield* viewRows(
						"user_saved_view_effective",
						`slug, user_id as "userId", plugin_id as "pluginId", plugin_installation_id as "installationId"`,
						users,
					),
				).toEqual(
					expected((userId, catalog) =>
						catalog.savedViews.map((view) => ({
							userId,
							slug: view.slug,
							pluginId: view.pluginId,
							installationId:
								catalog.plugins.find(({ pluginId }) => pluginId === view.pluginId)
									?.installationId ?? null,
						})),
					),
				);
				const executable = `id, user_id as "userId", plugin_id as "pluginId", installation_id as "installationId"`;
				const executables = [
					{ world: system, userId: system.userId, installationId: systemInstallation },
					{ world: system, userId: owned.userId, installationId: sharedInstallation },
					{ world: owned, userId: owned.userId, installationId: ownedInstallation },
				];
				const declarations = (name: string) =>
					sorted([
						...executables.map(({ world, userId, installationId }) => ({
							userId,
							installationId,
							pluginId: world.pluginId,
							id: `${name}-${world.revisionIds[0]}-${world.key}`,
						})),
						...users.map((userId) => ({
							userId,
							pluginId: null,
							installationId: null,
							id: `kernel:data-json:${userId}`,
						})),
					]);
				expect(yield* viewRows("user_import_source", executable, users)).toEqual(
					declarations("import"),
				);
				expect(yield* viewRows("user_integration_provider", executable, users)).toEqual(
					declarations("integration"),
				);
				const providers = executables.map(({ world, userId, installationId }) => ({
					userId,
					installationId,
					pluginId: world.pluginId,
					id: world === system ? systemProvider.id : ownedProvider.id,
				}));
				expect(yield* viewRows("user_sandbox_provider", executable, users)).toEqual(
					sorted(providers),
				);
				expect(
					yield* viewRows(
						"user_sandbox_provider_operation",
						`provider_id as "providerId", user_id as "userId", operation, options_schema as "optionsSchema"`,
						users,
					),
				).toEqual(
					sorted(
						providers.map(({ id, userId }) => ({
							userId,
							providerId: id,
							operation: "search",
							optionsSchema: { fields: {} },
						})),
					),
				);
			}),
		testTimeout,
	);
});
