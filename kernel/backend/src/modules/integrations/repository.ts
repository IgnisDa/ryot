import { DbError } from "@ryot-io/contract/errors";
import type {
	IntegrationExtraSettings,
	IntegrationProvider,
	IntegrationProviderSettings,
	IntegrationSnapshot,
} from "@ryot-io/contract/modules/integrations/schemas";
import type { IntegrationLot } from "@ryot-io/contract/modules/integrations/types";
import {
	type ImportRunId,
	IntegrationId,
	IntegrationWebhookToken,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { chunksOf } from "effect/Array";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { INSERT_BATCH_ROWS, insertRows } from "#platform/db/insert-many";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";

import { redactIntegrationForClient } from "./client-redaction";
import { integrationHealthExcludedFailureCodes } from "./health";

export type IntegrationRecord = IntegrationSnapshot & {
	readonly userId: UserId;
	readonly sourceKey: string;
	readonly pluginInstallationId: null | string;
};

type IntegrationRow = Omit<
	typeof schema.integration.$inferSelect,
	"retiring" | "excludedSites" | "failuresCountedFrom" | "clientProviderSpecifics"
>;

const integrationSelection = {
	id: schema.integration.id,
	lot: schema.integration.lot,
	name: schema.integration.name,
	userId: schema.integration.userId,
	provider: schema.integration.provider,
	createdAt: schema.integration.createdAt,
	updatedAt: schema.integration.updatedAt,
	sourceKey: schema.integration.sourceKey,
	isDisabled: schema.integration.isDisabled,
	webhookToken: schema.integration.webhookToken,
	extraSettings: schema.integration.extraSettings,
	lastFinishedAt: schema.integration.lastFinishedAt,
	minimumProgress: schema.integration.minimumProgress,
	maximumProgress: schema.integration.maximumProgress,
	providerSpecifics: schema.integration.providerSpecifics,
	pluginInstallationId: schema.integration.pluginInstallationId,
};

const { webhookToken: _webhookToken, ...integrationBackupFields } = integrationSelection;

const integrationBackupSelection = {
	...integrationBackupFields,
	excludedSites: schema.integration.excludedSites,
};

const clientIntegrationSelection = {
	...integrationSelection,
	providerSpecifics: schema.integration.clientProviderSpecifics,
};

const providerSettingsSchema = schema.definitionIntegrationProvider.settingsSchema;

const activeProviderDefinition = (
	provider: IntegrationProvider | typeof schema.integration.provider,
) =>
	and(
		eq(schema.definitionIntegrationProvider.pluginRevisionId, schema.plugin.activeRevisionId),
		eq(schema.definitionIntegrationProvider.slug, provider),
	);

const normalizeIntegration = (row: IntegrationRow): IntegrationRecord => {
	if (row.lot === "sink" && row.webhookToken === null) {
		throw new Error(`Sink integration '${row.id}' has no webhook token`);
	}
	return {
		lot: row.lot,
		name: row.name,
		provider: row.provider,
		sourceKey: row.sourceKey,
		isDisabled: row.isDisabled,
		id: IntegrationId.make(row.id),
		userId: UserId.make(row.userId),
		extraSettings: row.extraSettings,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		providerSpecifics: row.providerSpecifics,
		pluginInstallationId: row.pluginInstallationId,
		minimumProgress: Number.parseFloat(row.minimumProgress),
		maximumProgress: Number.parseFloat(row.maximumProgress),
		lastFinishedAt: row.lastFinishedAt?.toISOString() ?? null,
	};
};

const webhookTokenForLot = (lot: IntegrationLot) =>
	lot === "sink" ? IntegrationWebhookToken.make(crypto.randomUUID()) : null;

const ownedIntegrationWhere = (input: { userId: UserId; integrationId: IntegrationId }) =>
	and(eq(schema.integration.id, input.integrationId), eq(schema.integration.userId, input.userId));

export class IntegrationsRepository extends Context.Service<IntegrationsRepository>()(
	"@ryot-io/kernel-backend/modules/integrations/repository/IntegrationsRepository",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const auth = yield* AuthRepository;
			const hasAnyForUser = Effect.fn("IntegrationsRepository.hasAnyForUser")(function* (
				userId: UserId,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({ id: schema.integration.id })
						.from(schema.integration)
						.where(eq(schema.integration.userId, userId))
						.limit(1),
				);
				return row !== undefined;
			});

			const lockInstallationPlugin = Effect.fn(function* (pluginInstallationId: null | string) {
				if (pluginInstallationId === null) {
					return;
				}
				yield* database.run((db) =>
					db
						.select({ id: schema.plugin.id })
						.from(schema.plugin)
						.innerJoin(
							schema.pluginInstallation,
							eq(schema.pluginInstallation.pluginId, schema.plugin.id),
						)
						.where(eq(schema.pluginInstallation.id, pluginInstallationId))
						.for("share", { of: schema.plugin }),
				);
			});

			const clientProviderSpecifics = Effect.fn(function* (input: {
				provider: IntegrationProvider;
				pluginInstallationId: null | string;
				providerSpecifics: IntegrationProviderSettings;
			}) {
				if (input.pluginInstallationId === null) {
					return input.providerSpecifics;
				}
				const installationId = input.pluginInstallationId;
				const [row] = yield* database.run((db) =>
					db
						.select({ settingsSchema: providerSettingsSchema })
						.from(schema.pluginInstallation)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginInstallation.pluginId))
						.innerJoin(
							schema.definitionIntegrationProvider,
							activeProviderDefinition(input.provider),
						)
						.where(eq(schema.pluginInstallation.id, installationId))
						.limit(1),
				);
				return redactIntegrationForClient(row?.settingsSchema ?? null, input.providerSpecifics);
			});

			const refreshClientProviderSpecificsForPlugin = Effect.fn(
				"IntegrationsRepository.refreshClientProviderSpecificsForPlugin",
			)(function* (pluginId: string) {
				yield* database.run((db) =>
					db
						.select({ id: schema.plugin.id })
						.from(schema.plugin)
						.where(eq(schema.plugin.id, pluginId))
						.for("share"),
				);
				const locked = yield* database.run((db) =>
					db
						.select({ id: schema.integration.id })
						.from(schema.integration)
						.innerJoin(
							schema.pluginInstallation,
							eq(schema.pluginInstallation.id, schema.integration.pluginInstallationId),
						)
						.where(eq(schema.pluginInstallation.pluginId, pluginId))
						.orderBy(asc(schema.integration.id))
						.for("update", { of: schema.integration }),
				);
				if (locked.length === 0) {
					return;
				}
				const rows = yield* database.run((db) =>
					db
						.select({
							id: schema.integration.id,
							settingsSchema: providerSettingsSchema,
							providerSpecifics: schema.integration.providerSpecifics,
						})
						.from(schema.integration)
						.innerJoin(
							schema.pluginInstallation,
							eq(schema.pluginInstallation.id, schema.integration.pluginInstallationId),
						)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginInstallation.pluginId))
						.leftJoin(
							schema.definitionIntegrationProvider,
							activeProviderDefinition(schema.integration.provider),
						)
						.where(
							inArray(
								schema.integration.id,
								locked.map(({ id }) => id),
							),
						),
				);
				yield* Effect.forEach(
					rows,
					(row) =>
						database.run((db) =>
							db
								.update(schema.integration)
								.set({
									clientProviderSpecifics: redactIntegrationForClient(
										row.settingsSchema,
										row.providerSpecifics,
									),
								})
								.where(eq(schema.integration.id, row.id)),
						),
					{ discard: true },
				);
			});

			const insertMany = Effect.fn("IntegrationsRepository.insertMany")(function* (
				rows: ReadonlyArray<
					Omit<typeof schema.integration.$inferInsert, "clientProviderSpecifics"> & {
						readonly provider: IntegrationProvider;
						readonly pluginInstallationId: null | string;
						readonly providerSpecifics: IntegrationProviderSettings;
					}
				>,
			) {
				const values = yield* Effect.forEach(rows, (row) =>
					Effect.gen(function* () {
						yield* lockInstallationPlugin(row.pluginInstallationId);
						return { ...row, clientProviderSpecifics: yield* clientProviderSpecifics(row) };
					}),
				);
				const inserted = yield* Effect.forEach(chunksOf(values, INSERT_BATCH_ROWS), (chunk) =>
					database.run((db) =>
						insertRows(db, schema.integration, chunk).returning({ id: schema.integration.id }),
					),
				);
				return inserted.flat();
			});

			const createForUser = Effect.fn("IntegrationsRepository.createForUser")(function* (input: {
				userId: UserId;
				lot: IntegrationLot;
				isDisabled: boolean;
				name?: null | string;
				minimumProgress: string;
				maximumProgress: string;
				provider: IntegrationProvider;
				pluginInstallationId: null | string;
				extraSettings: IntegrationExtraSettings;
				excludedSites?: undefined | readonly string[];
				providerSpecifics: IntegrationProviderSettings;
			}) {
				yield* lockInstallationPlugin(input.pluginInstallationId);
				yield* database.acquireUserWriteLock(input.userId);
				const installationId = input.pluginInstallationId;
				if (installationId !== null) {
					const [installation] = yield* database.run((db) =>
						db
							.select({ retiring: schema.pluginInstallation.ingestionRetiring })
							.from(schema.pluginInstallation)
							.where(
								and(
									eq(schema.pluginInstallation.id, installationId),
									eq(schema.pluginInstallation.userId, input.userId),
								),
							)
							.limit(1),
					);
					if (!installation || installation.retiring) {
						return yield* new DbError({ message: "Integration installation has retired" });
					}
				}
				const [row] = yield* insertMany([
					{
						lot: input.lot,
						userId: input.userId,
						name: input.name ?? null,
						provider: input.provider,
						isDisabled: input.isDisabled,
						extraSettings: input.extraSettings,
						excludedSites: input.excludedSites,
						minimumProgress: input.minimumProgress,
						maximumProgress: input.maximumProgress,
						providerSpecifics: input.providerSpecifics,
						webhookToken: webhookTokenForLot(input.lot),
						pluginInstallationId: input.pluginInstallationId,
					},
				]);
				if (!row) {
					return yield* Effect.die("Integration row missing after insert");
				}
				return { id: IntegrationId.make(row.id) };
			});

			const getByWebhookToken = Effect.fn("IntegrationsRepository.getByWebhookToken")(function* (
				webhookToken: IntegrationWebhookToken,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select(integrationSelection)
						.from(schema.integration)
						.where(
							and(
								eq(schema.integration.webhookToken, webhookToken),
								eq(schema.integration.lot, "sink"),
								eq(schema.integration.retiring, false),
							),
						)
						.limit(1),
				);

				return row ? normalizeIntegration(row) : null;
			});

			const getForUser = Effect.fn("IntegrationsRepository.getForUser")(function* (input: {
				userId: UserId;
				integrationId: IntegrationId;
			}) {
				const [row] = yield* database.run((db) =>
					db
						.select(integrationSelection)
						.from(schema.integration)
						.where(ownedIntegrationWhere(input))
						.limit(1),
				);

				return row ? normalizeIntegration(row) : null;
			});

			const getClientForUser = Effect.fn("IntegrationsRepository.getClientForUser")(
				function* (input: { userId: UserId; integrationId: IntegrationId }) {
					const [row] = yield* database.run((db) =>
						db
							.select(clientIntegrationSelection)
							.from(schema.integration)
							.where(ownedIntegrationWhere(input))
							.limit(1),
					);

					return row ? normalizeIntegration(row) : null;
				},
			);

			const getUserDisableIntegrations = Effect.fn(
				"IntegrationsRepository.getUserDisableIntegrations",
			)(function* (input: { userId: UserId }) {
				return (yield* auth.getUserPreferences(input.userId))?.disableIntegrations === true;
			});
			const isUserDisabled = Effect.fn("IntegrationsRepository.isUserDisabled")(function* (input: {
				userId: UserId;
			}) {
				const user = yield* auth.findUserById(input.userId);
				return user?.disabledAt !== null;
			});

			const listEnabledYankIntegrations = Effect.fn(
				"IntegrationsRepository.listEnabledYankIntegrations",
			)(function* (input: { userId: null | UserId }) {
				const conditions = [
					eq(schema.integration.lot, "yank"),
					eq(schema.integration.isDisabled, false),
					eq(schema.integration.retiring, false),
					isNull(schema.user.disabledAt),
				];
				if (input.userId !== null) {
					conditions.push(eq(schema.integration.userId, input.userId));
				}
				const rows = yield* database.run((db) =>
					db
						.select(integrationSelection)
						.from(schema.integration)
						.innerJoin(schema.user, eq(schema.user.id, schema.integration.userId))
						.where(and(...conditions))
						.orderBy(desc(schema.integration.createdAt)),
				);

				return rows.map((row) => normalizeIntegration(row));
			});

			const listBrowserForUser = Effect.fn("IntegrationsRepository.listBrowserForUser")(function* (
				userId: UserId,
				integrationId?: IntegrationId,
			) {
				const rows = yield* database.run((db) =>
					db
						.select({ ...integrationSelection, excludedSites: schema.integration.excludedSites })
						.from(schema.integration)
						.where(
							and(
								eq(schema.integration.userId, userId),
								eq(schema.integration.lot, "browser"),
								eq(schema.integration.retiring, false),
								integrationId === undefined ? undefined : eq(schema.integration.id, integrationId),
							),
						)
						.orderBy(asc(schema.integration.id)),
				);
				return rows.map(({ excludedSites, ...row }) => ({
					excludedSites,
					integration: normalizeIntegration(row),
				}));
			});

			/** Applies `change` to an integration's current sites, so two browsers never undo each other. */
			const changeExcludedSites = Effect.fn("IntegrationsRepository.changeExcludedSites")(
				function* (
					input: { readonly userId: UserId; readonly integrationId: IntegrationId },
					change: (sites: ReadonlyArray<string>) => ReadonlyArray<string>,
				) {
					yield* database.requireTransaction;
					const owned = and(
						ownedIntegrationWhere(input),
						eq(schema.integration.lot, "browser"),
						eq(schema.integration.retiring, false),
					);
					const [row] = yield* database.run((db) =>
						db
							.select({ excludedSites: schema.integration.excludedSites })
							.from(schema.integration)
							.where(owned)
							.for("update"),
					);
					if (!row) {
						return null;
					}
					const excludedSites = change(row.excludedSites);
					yield* database.run((db) =>
						db.update(schema.integration).set({ excludedSites }).where(owned),
					);
					return excludedSites;
				},
			);

			const listPageForUser = Effect.fn("IntegrationsRepository.listPageForUser")(
				function* (input: {
					limit: number;
					userId: UserId;
					afterId?: string | undefined;
					isDisabled?: boolean | undefined;
					provider?: undefined | IntegrationProvider;
				}) {
					const conditions = [eq(schema.integration.userId, input.userId)];
					if (input.afterId !== undefined) {
						conditions.push(gt(schema.integration.id, input.afterId));
					}
					if (input.provider !== undefined) {
						conditions.push(eq(schema.integration.provider, input.provider));
					}
					if (input.isDisabled !== undefined) {
						conditions.push(eq(schema.integration.isDisabled, input.isDisabled));
					}

					const rows = yield* database.run((db) =>
						db
							.select(integrationSelection)
							.from(schema.integration)
							.where(and(...conditions))
							.orderBy(asc(schema.integration.id))
							.limit(input.limit + 1),
					);
					const items = rows.slice(0, input.limit).map((row) => normalizeIntegration(row));
					return {
						items,
						nextAfterId: rows.length > input.limit ? (items.at(-1)?.id ?? null) : null,
					};
				},
			);

			const listPluginProviderSettings = Effect.fn(
				"IntegrationsRepository.listPluginProviderSettings",
			)(function* (input: { userId: UserId; pluginId: string; providers: ReadonlyArray<string> }) {
				if (input.providers.length === 0) {
					return [];
				}
				return yield* database.run((db) =>
					db
						.select({
							provider: schema.integration.provider,
							providerSpecifics: schema.integration.providerSpecifics,
						})
						.from(schema.integration)
						.innerJoin(
							schema.pluginInstallation,
							eq(schema.pluginInstallation.id, schema.integration.pluginInstallationId),
						)
						.where(
							and(
								eq(schema.integration.userId, input.userId),
								eq(schema.integration.isDisabled, false),
								eq(schema.pluginInstallation.pluginId, input.pluginId),
								inArray(schema.integration.provider, [...input.providers]),
							),
						),
				);
			});

			const listForBackup = Effect.fn("IntegrationsRepository.listForBackup")(function* (
				userId: UserId,
				page?: { limit: number; afterId?: string | undefined },
			) {
				return yield* database.run((db) => {
					const query = db
						.select(integrationBackupSelection)
						.from(schema.integration)
						.where(
							and(
								eq(schema.integration.userId, userId),
								page?.afterId === undefined ? undefined : gt(schema.integration.id, page.afterId),
							),
						)
						.orderBy(asc(schema.integration.id));
					return page === undefined ? query : query.limit(page.limit);
				});
			});

			const updateForUser = Effect.fn("IntegrationsRepository.updateForUser")(function* (input: {
				userId: UserId;
				integrationId: IntegrationId;
				name?: null | string | undefined;
				isDisabled?: boolean | undefined;
				minimumProgress?: string | undefined;
				maximumProgress?: string | undefined;
				lastFinishedAt?: Date | null | undefined;
				excludedSites?: undefined | ReadonlyArray<string>;
				extraSettings?: undefined | IntegrationExtraSettings;
				providerSpecifics?: undefined | IntegrationProviderSettings;
			}) {
				type UpdateSet = Partial<typeof schema.integration.$inferInsert>;
				const updates: UpdateSet = {};
				if (input.name !== undefined) {
					updates.name = input.name;
				}
				if (input.isDisabled !== undefined) {
					updates.isDisabled = input.isDisabled;
				}

				if (input.minimumProgress !== undefined) {
					updates.minimumProgress = input.minimumProgress;
				}
				if (input.maximumProgress !== undefined) {
					updates.maximumProgress = input.maximumProgress;
				}
				if (input.lastFinishedAt !== undefined) {
					updates.lastFinishedAt = input.lastFinishedAt;
				}
				if (input.extraSettings !== undefined) {
					updates.extraSettings = input.extraSettings;
				}
				if (input.excludedSites !== undefined) {
					updates.excludedSites = input.excludedSites;
				}
				if (input.providerSpecifics !== undefined) {
					const [existing] = yield* database.run((db) =>
						db
							.select({
								provider: schema.integration.provider,
								pluginInstallationId: schema.integration.pluginInstallationId,
							})
							.from(schema.integration)
							.where(ownedIntegrationWhere(input))
							.limit(1),
					);
					if (!existing) {
						return null;
					}
					yield* lockInstallationPlugin(existing.pluginInstallationId);
					yield* database.run((db) =>
						db
							.select({ id: schema.integration.id })
							.from(schema.integration)
							.where(ownedIntegrationWhere(input))
							.for("update"),
					);
					updates.providerSpecifics = input.providerSpecifics;
					updates.clientProviderSpecifics = yield* clientProviderSpecifics({
						...existing,
						providerSpecifics: input.providerSpecifics,
					});
				}

				if (Object.keys(updates).length === 0) {
					const [row] = yield* database.run((db) =>
						db
							.select({ id: schema.integration.id })
							.from(schema.integration)
							.where(ownedIntegrationWhere(input))
							.limit(1),
					);
					return row ? { id: IntegrationId.make(row.id) } : null;
				}

				const [row] = yield* database.run((db) =>
					db
						.update(schema.integration)
						.set({ ...updates, failuresCountedFrom: sql`now()` })
						.where(ownedIntegrationWhere(input))
						.returning({ id: schema.integration.id }),
				);

				return row ? { id: IntegrationId.make(row.id) } : null;
			});

			const disableForUserIfEnabled = Effect.fn("IntegrationsRepository.disableForUserIfEnabled")(
				function* (input: {
					userId: UserId;
					importRunId: ImportRunId;
					integrationId: IntegrationId;
				}) {
					const [row] = yield* database.run((db) =>
						db
							.update(schema.integration)
							.set({ isDisabled: true })
							.where(
								and(
									ownedIntegrationWhere(input),
									eq(schema.integration.isDisabled, false),
									sql`${schema.integration.failuresCountedFrom} <= (select ${schema.importRun.createdAt} from ${schema.importRun} where ${schema.importRun.id} = ${input.importRunId})`,
								),
							)
							.returning({ id: schema.integration.id }),
					);
					return row !== undefined;
				},
			);

			const recordRunFinished = Effect.fn("IntegrationsRepository.recordRunFinished")(
				function* (input: { userId: UserId; finishedAt: Date; integrationId: IntegrationId }) {
					yield* database.run((db) =>
						db
							.update(schema.integration)
							.set({ lastFinishedAt: input.finishedAt })
							.where(
								and(
									ownedIntegrationWhere(input),
									sql`${schema.integration.lastFinishedAt} is null or ${schema.integration.lastFinishedAt} < ${input.finishedAt}`,
								),
							),
					);
				},
			);

			const listRecentHealthStatuses = Effect.fn("IntegrationsRepository.listRecentHealthStatuses")(
				function* (input: { userId: UserId; integrationId: IntegrationId }) {
					return yield* database.run((db) =>
						db
							.select({ status: schema.importRun.status })
							.from(schema.importRun)
							.innerJoin(
								schema.integration,
								and(
									eq(schema.integration.id, schema.importRun.integrationId),
									lte(schema.integration.failuresCountedFrom, schema.importRun.createdAt),
								),
							)
							.where(
								and(
									eq(schema.importRun.userId, input.userId),
									eq(schema.importRun.integrationId, input.integrationId),
									inArray(schema.importRun.status, ["completed", "failed", "cancelled"]),
									sql`coalesce(${schema.importRun.failureReason} ->> 'code', '') not in (${sql.join(
										integrationHealthExcludedFailureCodes.map((code) => sql`${code}`),
										sql`, `,
									)})`,
								),
							)
							.orderBy(desc(schema.importRun.createdAt), desc(schema.importRun.id))
							.limit(5),
					);
				},
			);

			const hasAutoDisableClaim = Effect.fn("IntegrationsRepository.hasAutoDisableClaim")(
				function* (importRunId: ImportRunId) {
					const rows = yield* database.run((db) =>
						db
							.select({ id: schema.importRun.id })
							.from(schema.importRun)
							.where(
								and(
									eq(schema.importRun.id, importRunId),
									isNotNull(schema.importRun.autoDisabledAt),
								),
							),
					);
					return rows.length > 0;
				},
			);

			const insertAutoDisableClaim = Effect.fn("IntegrationsRepository.insertAutoDisableClaim")(
				function* (input: { importRunId: ImportRunId }) {
					yield* database.run((db) =>
						db
							.update(schema.importRun)
							.set({ autoDisabledAt: sql`now()`, updatedAt: sql`${schema.importRun.updatedAt}` })
							.where(eq(schema.importRun.id, input.importRunId)),
					);
				},
			);

			const deleteForUser = Effect.fn("IntegrationsRepository.deleteForUser")(function* (input: {
				userId: UserId;
				integrationId: IntegrationId;
			}) {
				yield* database.acquireUserWriteLock(input.userId);
				const rows = yield* database.run((db) =>
					db
						.delete(schema.integration)
						.where(
							and(
								ownedIntegrationWhere(input),
								eq(schema.integration.retiring, true),
								sql`not exists (select 1 from ${schema.importRun} where ${schema.importRun.integrationId} = ${input.integrationId} and (${schema.importRun.status} in ('pending', 'blocked', 'running', 'cancelling') or ${schema.importRun.pins} is not null or exists (select 1 from ${schema.importItem} where ${schema.importItem.kind} = 'payload' and ${schema.importItem.runId} = ${schema.importRun.id} and not ${schema.importItem.released})))`,
							),
						)
						.returning({ id: schema.integration.id }),
				);
				if (rows.length === 0 && (yield* getForUser(input))) {
					return yield* new DbError({ message: "Integration retirement cleanup is incomplete" });
				}
				return yield* Effect.void;
			});
			const beginRetirement = Effect.fn("IntegrationsRepository.beginRetirement")(
				function* (input: { userId: UserId; integrationId: IntegrationId }) {
					yield* database.requireTransaction;
					yield* database.acquireUserWriteLock(input.userId);
					const rows = yield* database.run((db) =>
						db
							.update(schema.integration)
							.set({ retiring: true })
							.where(ownedIntegrationWhere(input))
							.returning({ id: schema.integration.id }),
					);
					return rows.length > 0;
				},
			);

			return {
				getForUser,
				insertMany,
				listForBackup,
				createForUser,
				hasAnyForUser,
				updateForUser,
				deleteForUser,
				isUserDisabled,
				listPageForUser,
				beginRetirement,
				getClientForUser,
				getByWebhookToken,
				recordRunFinished,
				listBrowserForUser,
				changeExcludedSites,
				hasAutoDisableClaim,
				insertAutoDisableClaim,
				disableForUserIfEnabled,
				listRecentHealthStatuses,
				getUserDisableIntegrations,
				listPluginProviderSettings,
				listEnabledYankIntegrations,
				refreshClientProviderSpecificsForPlugin,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(AuthRepository.layer));
}
