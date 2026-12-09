import { describe, expect } from "bun:test";

import { IntegrationId, PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { Deferred, Effect, Fiber, Layer } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { PluginConfigRevisions } from "#modules/plugins/configuration/revisions";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import {
	persistUserPlugin,
	pluginRepositoriesLayer,
	userPluginIngestionLayer,
} from "#modules/plugins/store.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer, makeConfigProviderLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { IntegrationsRepository } from "./repository";

const owner = UserId.make("owner");
const timestamp = new Date("2026-09-23T00:00:00.000Z");

const providerPackage = (version: string, endpointSecret: boolean, packageId?: PluginPackageId) => {
	const plugin = revisionPackage("notes", version, "notes-entity", packageId);
	return {
		...plugin,
		manifest: {
			...plugin.manifest,
			integrationProviders: [
				{
					slug: "notes-push",
					lot: "push" as const,
					name: { key: "test.notes-push" },
					description: { key: "test.push-progress-to-notes" },
					settingsSchema: {
						fields: {
							token: {
								secret: true,
								type: "string",
								description: "API token",
								label: { key: "test.token" },
							},
							endpoint: {
								type: "string",
								description: "Server URL",
								label: { key: "test.endpoint" },
								...(endpointSecret ? { secret: true } : {}),
							},
						},
					},
				},
			],
		},
	} satisfies typeof plugin;
};

const integration = {
	isDisabled: false,
	lot: "push" as const,
	minimumProgress: "2",
	maximumProgress: "95",
	extraSettings: { disableOnContinuousErrors: false },
};

const repositoryLayer = IntegrationsRepository.layer.pipe(Layer.provide(makeAppConfigLayer()));

layer(
	repositoryLayer.pipe(
		Layer.provideMerge(PluginConfigEncryptionKey.layer),
		Layer.provideMerge(isolatedDatabaseLayer("integration_yank_listing")),
		Layer.provideMerge(makeConfigProviderLayer()),
	),
)((test) => {
	test.effect(
		"lists enabled yank integrations only for active users",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* IntegrationsRepository;
				const activeUserId = UserId.make("active-yank-user");
				const disabledUserId = UserId.make("disabled-yank-user");
				const pluginId = "yank-listing-fixture-plugin";
				const activeInstallationId = "active-yank-installation";
				const disabledInstallationId = "disabled-yank-installation";
				const activeYankId = IntegrationId.make("active-yank-integration");
				const disabledUserYankId = IntegrationId.make("disabled-user-yank-integration");
				const disabledIntegrationId = IntegrationId.make("disabled-integration");
				const nonYankId = IntegrationId.make("non-yank-integration");

				yield* database.run((db) =>
					db.insert(tables.user).values([
						{ name: "Active", id: activeUserId, email: "active-yank@example.test" },
						{
							name: "Disabled",
							id: disabledUserId,
							disabledAt: timestamp,
							email: "disabled-yank@example.test",
						},
					]),
				);
				yield* database.run((db) =>
					db
						.insert(tables.plugin)
						.values({
							id: pluginId,
							status: "inactive",
							packageId: PluginPackageId.make("fixture/yank"),
						}),
				);
				yield* database.run((db) =>
					db.insert(tables.pluginInstallation).values([
						{ pluginId, userId: activeUserId, id: activeInstallationId },
						{ pluginId, userId: disabledUserId, id: disabledInstallationId },
					]),
				);

				const yankIntegration = {
					lot: "yank",
					isDisabled: false,
					userId: activeUserId,
					providerSpecifics: {},
					provider: "fixture-yank",
					clientProviderSpecifics: {},
					pluginInstallationId: activeInstallationId,
					extraSettings: { disableOnContinuousErrors: false },
				} satisfies typeof tables.integration.$inferInsert;
				yield* database.run((db) =>
					db.insert(tables.integration).values([
						{ ...yankIntegration, id: activeYankId },
						{
							...yankIntegration,
							id: disabledUserYankId,
							userId: disabledUserId,
							pluginInstallationId: disabledInstallationId,
						},
						{ ...yankIntegration, isDisabled: true, id: disabledIntegrationId },
						{ ...yankIntegration, lot: "push", id: nonYankId },
					]),
				);

				expect(
					(yield* repository.listEnabledYankIntegrations({ userId: null })).map(({ id }) => id),
				).toEqual([activeYankId]);
				expect(
					(yield* repository.listEnabledYankIntegrations({ userId: activeUserId })).map(
						({ id }) => id,
					),
				).toEqual([activeYankId]);
				expect(yield* repository.listEnabledYankIntegrations({ userId: disabledUserId })).toEqual(
					[],
				);
				expect(yield* repository.isUserDisabled({ userId: disabledUserId })).toBe(true);
				expect(yield* repository.isUserDisabled({ userId: activeUserId })).toBe(false);
				expect(yield* repository.isUserDisabled({ userId: UserId.make("missing-yank-user") })).toBe(
					true,
				);
			}),
		testTimeout,
	);

	test.effect(
		"pages a user's integrations by id after the cursor",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* IntegrationsRepository;
				const userId = UserId.make("paged-user");
				const pluginId = "paged-fixture-plugin";
				const pluginInstallationId = "paged-installation";
				yield* database.run((db) =>
					db.insert(tables.user).values({ id: userId, name: "Paged", email: "paged@example.test" }),
				);
				yield* database.run((db) =>
					db
						.insert(tables.plugin)
						.values({
							id: pluginId,
							status: "inactive",
							packageId: PluginPackageId.make("fixture/paged"),
						}),
				);
				yield* database.run((db) =>
					db
						.insert(tables.pluginInstallation)
						.values({ userId, pluginId, id: pluginInstallationId }),
				);
				const first = IntegrationId.make("paged-a");
				const second = IntegrationId.make("paged-b");
				const third = IntegrationId.make("paged-c");
				const disabled = IntegrationId.make("paged-disabled");
				const ids = [first, second, third, disabled];
				yield* database.run((db) =>
					db
						.insert(tables.integration)
						.values(
							ids.map((id) => ({
								id,
								userId,
								lot: "push" as const,
								pluginInstallationId,
								providerSpecifics: {},
								provider: "fixture-push",
								clientProviderSpecifics: {},
								isDisabled: id === disabled,
								extraSettings: { disableOnContinuousErrors: false },
							})),
						),
				);
				const page = (afterId?: string) =>
					repository
						.listPageForUser({ userId, afterId, limit: 2, isDisabled: false })
						.pipe(
							Effect.map(({ items, nextAfterId }) => ({
								nextAfterId,
								ids: items.map(({ id }) => id),
							})),
						);

				expect(yield* page()).toEqual({ nextAfterId: second, ids: [first, second] });
				expect(yield* page(second)).toEqual({ ids: [third], nextAfterId: null });
			}),
		testTimeout,
	);

	test.effect(
		"lists the settings of a user's enabled integrations with a plugin's providers",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* IntegrationsRepository;
				const userId = UserId.make("server-user");
				const otherUserId = UserId.make("other-server-user");
				const pluginId = "server-fixture-plugin";
				const otherPluginId = "other-server-fixture-plugin";
				yield* database.run((db) =>
					db.insert(tables.user).values([
						{ id: userId, name: "Server", email: "server@example.test" },
						{ name: "Other", id: otherUserId, email: "other-server@example.test" },
					]),
				);
				yield* database.run((db) =>
					db.insert(tables.plugin).values([
						{ id: pluginId, status: "inactive", packageId: PluginPackageId.make("fixture/server") },
						{
							id: otherPluginId,
							status: "inactive",
							packageId: PluginPackageId.make("fixture/other-server"),
						},
					]),
				);
				yield* database.run((db) =>
					db.insert(tables.pluginInstallation).values([
						{ userId, pluginId, id: "server-installation" },
						{ userId, pluginId: otherPluginId, id: "other-plugin-installation" },
						{ pluginId, userId: otherUserId, id: "other-user-installation" },
					]),
				);
				const serverIntegration = (
					id: string,
					provider: string,
					pluginInstallationId: string,
					overrides: Partial<typeof tables.integration.$inferInsert> = {},
				) =>
					({
						userId,
						provider,
						lot: "push",
						isDisabled: false,
						pluginInstallationId,
						id: IntegrationId.make(id),
						clientProviderSpecifics: {},
						extraSettings: { disableOnContinuousErrors: false },
						providerSpecifics: { baseUrl: `https://${id}.lan` },
						...overrides,
					}) satisfies typeof tables.integration.$inferInsert;
				yield* database.run((db) =>
					db
						.insert(tables.integration)
						.values([
							serverIntegration("radarr", "radarr", "server-installation"),
							serverIntegration("sonarr", "sonarr", "server-installation"),
							serverIntegration("komga", "komga", "server-installation", { isDisabled: true }),
							serverIntegration("other-plugin", "radarr", "other-plugin-installation"),
							serverIntegration("other-user", "radarr", "other-user-installation", {
								userId: otherUserId,
							}),
						]),
				);

				expect(
					yield* repository.listPluginProviderSettings({
						userId,
						pluginId,
						providers: ["radarr", "komga"],
					}),
				).toEqual([{ provider: "radarr", providerSpecifics: { baseUrl: "https://radarr.lan" } }]);
				expect(
					yield* repository.listPluginProviderSettings({ userId, pluginId, providers: [] }),
				).toEqual([]);
			}),
		testTimeout,
	);
});

const repositories = Layer.mergeAll(pluginRepositoriesLayer, IntegrationsRepository.layer).pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			DefinitionRepository.layer,
			PluginConfigRevisions.layer,
			PluginConfigEncryptionKey.layer,
		),
	),
	Layer.provide(makeAppConfigLayer()),
);

const seedOwner = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db.insert(tables.user).values({ id: owner, name: "Owner", email: "owner@example.test" }),
		);
	}),
);

const committedDatabaseLayer = seedOwner.pipe(
	Layer.provideMerge(userPluginIngestionLayer.pipe(Layer.provideMerge(repositories))),
	Layer.provideMerge(isolatedDatabaseLayer("integration_race")),
	Layer.provideMerge(makeConfigProviderLayer()),
);

const waitForLockedTransaction = Effect.fn(function* (attempts?: number) {
	const session = yield* DatabaseSession;
	return yield* session.run((db) =>
		Effect.gen(function* () {
			for (let attempt = 0; attempt < (attempts ?? 2_000); attempt += 1) {
				const [waiting] = yield* db.execute<{ readonly count: number }>(
					sql`select count(*)::int as count from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
					"objects",
				);
				if ((waiting?.count ?? 0) > 0) {
					return true;
				}
			}
			return false;
		}),
	);
});

describe("integration client settings projection", () => {
	layer(
		userPluginIngestionLayer.pipe(
			Layer.provideMerge(repositoryLayer),
			Layer.provideMerge(revisionDatabaseLayer),
		),
	)((test) => {
		test.effect(
			"strips secrets on create and update and recomputes when the revision changes",
			() =>
				Effect.gen(function* () {
					const original = providerPackage("v1", false);
					const installed = yield* installRevisionPackage(original, owner);
					const integrations = yield* IntegrationsRepository;
					const created = yield* integrations.createForUser({
						...integration,
						userId: owner,
						provider: "notes-push",
						pluginInstallationId: installed.installation.id,
						providerSpecifics: { kind: "notes", token: "secret-a", endpoint: "https://notes.test" },
					});
					expect(
						(yield* integrations.getForUser({ userId: owner, integrationId: created.id }))
							?.providerSpecifics,
					).toMatchObject({ token: "secret-a" });
					const client = integrations
						.getClientForUser({ userId: owner, integrationId: created.id })
						.pipe(Effect.map((row) => row?.providerSpecifics));
					expect(yield* client).toEqual({ kind: "notes", endpoint: "https://notes.test" });
					yield* integrations.updateForUser({
						userId: owner,
						integrationId: created.id,
						providerSpecifics: { kind: "notes", token: "secret-b", endpoint: "https://other.test" },
					});
					expect(yield* client).toEqual({ kind: "notes", endpoint: "https://other.test" });
					yield* (yield* DatabaseSession).transaction(
						persistUserPlugin(providerPackage("v2", true, original.manifest.metadata.packageId), {
							scope: "user",
							ownerId: owner,
						}),
					);
					expect(yield* client).toEqual({ kind: "notes" });
				}),
			testTimeout,
		);
	});

	layer(repositoryLayer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
		test.effect(
			"computes restored settings and keeps only the kind for an undeclared provider",
			() =>
				Effect.gen(function* () {
					const installed = yield* installRevisionPackage(providerPackage("v1", false), owner);
					const integrations = yield* IntegrationsRepository;
					const restore = (id: string, provider: string) =>
						integrations.insertMany([
							{
								...integration,
								id,
								provider,
								name: null,
								sourceKey: id,
								userId: owner,
								lastFinishedAt: null,
								createdAt: timestamp,
								updatedAt: timestamp,
								pluginInstallationId: installed.installation.id,
								providerSpecifics: {
									kind: "notes",
									token: "secret",
									endpoint: "https://notes.test",
								},
							},
						]);
					const client = (id: string) =>
						integrations
							.getClientForUser({ userId: owner, integrationId: IntegrationId.make(id) })
							.pipe(Effect.map((row) => row?.providerSpecifics));
					yield* restore("declared", "notes-push");
					yield* restore("undeclared", "removed-push");
					expect(yield* client("declared")).toEqual({
						kind: "notes",
						endpoint: "https://notes.test",
					});
					expect(yield* client("undeclared")).toEqual({ kind: "notes" });
				}),
			testTimeout,
		);
	});

	layer(committedDatabaseLayer)((test) => {
		test.effect(
			"recomputes settings from the committed revision when a save races a revision change",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const integrations = yield* IntegrationsRepository;
					const inTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
						session.transaction(effect);
					const original = providerPackage("v1", false);
					const installed = yield* installRevisionPackage(original, owner);
					const created = yield* inTransaction(
						integrations.createForUser({
							...integration,
							userId: owner,
							provider: "notes-push",
							pluginInstallationId: installed.installation.id,
							providerSpecifics: {
								kind: "notes",
								token: "secret-a",
								endpoint: "https://notes.test",
							},
						}),
					);
					const persisted = yield* Deferred.make<void>();
					const release = yield* Deferred.make<void>();
					const revisionChange = yield* Effect.forkChild(
						inTransaction(
							Effect.gen(function* () {
								yield* persistUserPlugin(
									providerPackage("v2", true, original.manifest.metadata.packageId),
									{ scope: "user", ownerId: owner },
								);
								yield* Deferred.succeed(persisted, undefined);
								yield* Deferred.await(release);
							}),
						),
					);
					yield* Deferred.await(persisted);
					const save = yield* Effect.forkChild(
						inTransaction(
							integrations.updateForUser({
								userId: owner,
								integrationId: created.id,
								providerSpecifics: {
									kind: "notes",
									token: "secret-b",
									endpoint: "https://other.test",
								},
							}),
						),
					);
					expect(yield* waitForLockedTransaction()).toBe(true);
					yield* Deferred.succeed(release, undefined);
					yield* Fiber.join(revisionChange);
					yield* Fiber.join(save);
					const client = yield* integrations.getClientForUser({
						userId: owner,
						integrationId: created.id,
					});
					expect(client?.providerSpecifics).toEqual({ kind: "notes" });
					expect(
						(yield* integrations.getForUser({ userId: owner, integrationId: created.id }))
							?.providerSpecifics,
					).toMatchObject({ endpoint: "https://other.test" });
				}),
			testTimeout,
		);
	});
});
