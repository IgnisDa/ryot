import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { stampPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import {
	type DeclaredDefinitionOwner,
	declaredOwnerPluginId,
	pluginPackageKey,
	type PluginPackageReference,
} from "@ryot-io/contract/modules/plugins/references";
import { resolvePluginDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { PluginId, type PluginPackageId } from "@ryot-io/contract/schema/brands";
import { and, asc, eq, getTableColumns, inArray, isNull, or, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { Context, Effect, Layer, Result } from "effect";

import { lockPluginIngestionShared } from "#modules/plugins/packages/ingestion-fence";
import { DatabaseSession } from "#platform/db/session";
import { type WriteScope, writeState, WriteTransaction } from "#platform/db/write-transaction";
import { compareNullableText } from "#platform/order";
import * as schema from "#schema/tables/combined";

export type CatalogSavedView = Owner & Effective & SavedViewRow;

export type CatalogEventSchema = Owner & Effective & EventSchemaRow;

export type CatalogEntitySchema = Owner & Effective & EntitySchemaRow;

export type CatalogSignalSchema = Owner & Effective & SignalSchemaRow;

export type CatalogRelationshipSchema = Owner & Effective & RelationshipSchemaRow;

export type CatalogFold = Effective &
	PluginManifest["folds"][number] & {
		readonly pluginId: string;
		readonly pluginRevisionId: string;
		readonly unresolved: null | "schema" | "dependency";
		readonly packagePluginIds: ReadonlyMap<string, string>;
	};

export const foldOwnerPluginId = (
	fold: Pick<CatalogFold, "pluginId" | "packagePluginIds">,
	owner: DeclaredDefinitionOwner,
) =>
	declaredOwnerPluginId(fold.pluginId, owner, (reference) =>
		fold.packagePluginIds.get(pluginPackageKey(reference)),
	);

export const foldOwnedRows = <
	Row extends { readonly slug: string; readonly pluginId: null | string },
>(
	fold: Pick<CatalogFold, "pluginId" | "packagePluginIds">,
	rows: ReadonlyArray<Row>,
	owner: DeclaredDefinitionOwner,
	slug: string,
) => {
	const pluginId = foldOwnerPluginId(fold, owner);
	return rows.filter((row) => row.pluginId === pluginId && row.slug === slug);
};

export type UserCatalog = DefinitionCatalogRows & {
	readonly userId: string;
	readonly folds: ReadonlyArray<CatalogFold>;
	readonly plugins: ReadonlyArray<UserPlugin>;
};
export type CatalogCalendarSource = Effective &
	CalendarSourceRow & {
		readonly pluginId: string;
		readonly pluginScope: PluginScope;
		readonly packageId: PluginPackageId;
	};
type PluginScope = UserPlugin["scope"];
const isReadyPackage =
	(reference: PluginPackageReference) =>
	(plugin: UserPlugin): boolean =>
		plugin.packageId === reference.packageId &&
		plugin.scope === reference.scope &&
		plugin.health === "ready" &&
		plugin.isDefinitionEffective &&
		plugin.isExecutable;

export const resolveDeclaredQuery = (
	pluginId: PluginId,
	declaration: NonNullable<PluginManifest["queries"]>[string],
) => {
	const { entitlement } = declaration;
	if (declaration.kind === "script") {
		return {
			entitlement,
			kind: "script" as const,
			result: declaration.result,
			scriptSlug: declaration.scriptSlug,
			parameters: stampPropertySchema(pluginId, declaration.parameters),
		};
	}
	const document = resolvePluginDocument(pluginId, declaration.document);
	return Result.isFailure(document)
		? null
		: { entitlement, kind: "document" as const, document: document.success };
};

export type ResolvedDeclaredQuery = NonNullable<ReturnType<typeof resolveDeclaredQuery>>;

export type UserPlugin = typeof schema.userPlugin.$inferSelect & {
	readonly isAccountDisabled: boolean;
};
type Effective = { readonly isEffective: boolean };
type SavedViewRow = typeof schema.definitionSavedView.$inferSelect;

type EntitySchemaRow = typeof schema.definitionEntitySchema.$inferSelect;
type SignalSchemaRow = typeof schema.definitionSignalSchema.$inferSelect;
type CalendarSourceRow = typeof schema.definitionCalendarSource.$inferSelect;
type RelationshipSchemaRow = typeof schema.definitionRelationshipSchema.$inferSelect;
type GlobalCatalog = DefinitionCatalogRows & { readonly plugins: ReadonlyArray<GlobalPlugin> };

type Owner = {
	readonly pluginId: null | string;
	readonly pluginScope: null | PluginScope;
	readonly packageId: null | PluginPackageId;
};

type EventSchemaRow = typeof schema.definitionEventSchema.$inferSelect & {
	readonly entitySchemaSlug: string;
	readonly pluginRevisionId: null | string;
};
type GlobalPlugin = {
	readonly pluginId: string;
	readonly isExecutable: boolean;
	readonly activeRevisionId: string;
	readonly packageId: PluginPackageId;
	readonly configRevisionId: null | string;
};

type RevisionSections = Pick<
	typeof schema.pluginRevision.$inferSelect,
	| "hooks"
	| "folds"
	| "client"
	| "scripts"
	| "queries"
	| "workflows"
	| "configSchema"
	| "signalSchemas"
	| "oauthProviders"
	| "startingPoints"
	| "agentInstructions"
	| "userSettingsSchema"
>;

type DefinitionCatalogRows = {
	readonly savedViews: ReadonlyArray<CatalogSavedView>;
	readonly eventSchemas: ReadonlyArray<CatalogEventSchema>;
	readonly entitySchemas: ReadonlyArray<CatalogEntitySchema>;
	readonly signalSchemas: ReadonlyArray<CatalogSignalSchema>;
	readonly calendarSources: ReadonlyArray<CatalogCalendarSource>;
	readonly relationshipSchemas: ReadonlyArray<CatalogRelationshipSchema>;
};

type RevisionCatalog = {
	readonly sections: RevisionSections;
	readonly savedViews: ReadonlyArray<SavedViewRow>;
	readonly eventSchemas: ReadonlyArray<EventSchemaRow>;
	readonly entitySchemas: ReadonlyArray<EntitySchemaRow>;
	readonly signalSchemas: ReadonlyArray<SignalSchemaRow>;
	readonly calendarSources: ReadonlyArray<CalendarSourceRow>;
	readonly relationshipSchemas: ReadonlyArray<RelationshipSchemaRow>;
};

const kernelOwner: Owner = { pluginId: null, packageId: null, pluginScope: null };

const scopeRank = (scope: null | PluginScope) => {
	if (scope === null) {
		return 0;
	}
	return scope === "system" ? 1 : 2;
};

/** Kernel rows first (or last with `pluginsFirst`), then system and user plugins, by package and position. */
export const catalogOrder =
	(pluginsFirst = false) =>
	(left: Owner & { readonly position: number }, right: Owner & { readonly position: number }) => {
		const rank = scopeRank(left.pluginScope) - scopeRank(right.pluginScope);
		return (
			(pluginsFirst ? -rank : rank) ||
			compareNullableText(left.packageId, right.packageId) ||
			left.position - right.position
		);
	};

const emptyRevision: RevisionCatalog = {
	savedViews: [],
	eventSchemas: [],
	entitySchemas: [],
	signalSchemas: [],
	calendarSources: [],
	relationshipSchemas: [],
	sections: {
		hooks: [],
		folds: [],
		scripts: [],
		workflows: [],
		signalSchemas: [],
		client: undefined,
		queries: undefined,
		agentInstructions: null,
		oauthProviders: undefined,
		startingPoints: undefined,
		configSchema: { fields: {} },
		userSettingsSchema: undefined,
	},
};

const groupByRevision = <Row extends { readonly pluginRevisionId: null | string }>(
	rows: ReadonlyArray<Row>,
) => {
	const grouped = new Map<null | string, Array<Row>>();
	for (const row of rows) {
		grouped.set(row.pluginRevisionId, [...(grouped.get(row.pluginRevisionId) ?? []), row]);
	}
	return grouped;
};

const revisionWhere = (column: PgColumn, ids: ReadonlyArray<null | string>) => {
	const revisionIds = ids.filter((id) => id !== null);
	return or(
		ids.includes(null) ? isNull(column) : undefined,
		revisionIds.length > 0 ? inArray(column, revisionIds) : undefined,
	);
};

export const pluginOwner = (plugin: Pick<UserPlugin, "scope" | "pluginId" | "packageId">) => ({
	pluginId: plugin.pluginId,
	pluginScope: plugin.scope,
	packageId: plugin.packageId,
});

const unresolvedFold = (
	fold: Omit<CatalogFold, "unresolved">,
	entitySchemas: ReadonlyArray<CatalogEntitySchema>,
	eventSchemas: ReadonlyArray<CatalogEventSchema>,
): CatalogFold["unresolved"] => {
	const owners = [fold.subject, ...fold.events, ...fold.entityProperties].map(({ owner }) => owner);
	if (owners.some((owner) => foldOwnerPluginId(fold, owner) === undefined)) {
		return "dependency";
	}
	const declared =
		foldOwnedRows(fold, entitySchemas, fold.subject.owner, fold.subject.entitySchemaSlug).length >
			0 &&
		fold.events.every(
			({ owner, eventSchemaSlug }) =>
				foldOwnedRows(fold, eventSchemas, owner, eventSchemaSlug).length > 0,
		) &&
		fold.entityProperties.every(({ owner, properties, entitySchemaSlug }) =>
			foldOwnedRows(fold, entitySchemas, owner, entitySchemaSlug).some(({ propertiesSchema }) =>
				properties.every((property) => Object.hasOwn(propertiesSchema.fields, property)),
			),
		);
	return declared ? null : "schema";
};

const resolveUserCatalog = (
	userId: string,
	plugins: ReadonlyArray<UserPlugin>,
	kernel: RevisionCatalog,
	revisions: ReadonlyMap<string, RevisionCatalog>,
): UserCatalog => {
	const listed = plugins.filter(({ isListed }) => isListed);
	const revisionOf = (plugin: UserPlugin) =>
		revisions.get(plugin.activeRevisionId) ?? emptyRevision;
	const entitySchemas: Array<CatalogEntitySchema> = [
		...kernel.entitySchemas.map((row) => ({ ...row, ...kernelOwner, isEffective: true })),
		...listed.flatMap((plugin) =>
			revisionOf(plugin).entitySchemas.map((row) =>
				Object.assign({}, row, pluginOwner(plugin), { isEffective: plugin.isDefinitionEffective }),
			),
		),
	];
	const entityById = new Map(entitySchemas.map((row) => [row.id, row]));
	const eventSchemas = [kernel, ...listed.map(revisionOf)].flatMap((revision) =>
		revision.eventSchemas.flatMap((row) => {
			const entity = entityById.get(row.entitySchemaId);
			return entity
				? [
						{
							...row,
							pluginId: entity.pluginId,
							packageId: entity.packageId,
							isEffective: entity.isEffective,
							pluginScope: entity.pluginScope,
						},
					]
				: [];
		}),
	);
	const declaresEntity = (revision: RevisionCatalog, slug: null | string) =>
		slug === null || revision.entitySchemas.some((entity) => entity.slug === slug);
	const relationshipSchemas: Array<CatalogRelationshipSchema> = [
		...kernel.relationshipSchemas.map((row) => ({ ...row, ...kernelOwner, isEffective: true })),
		...listed.flatMap((plugin) => {
			const revision = revisionOf(plugin);
			return revision.relationshipSchemas
				.filter(
					(row) =>
						declaresEntity(revision, row.sourceEntitySchemaSlug) &&
						declaresEntity(revision, row.targetEntitySchemaSlug),
				)
				.map((row) =>
					Object.assign({}, row, pluginOwner(plugin), {
						isEffective: plugin.isDefinitionEffective,
					}),
				);
		}),
	];
	const relationshipOf = (plugin: UserPlugin, slug: string) =>
		relationshipSchemas.find((row) => row.pluginId === plugin.pluginId && row.slug === slug);
	const signalSchemas: Array<CatalogSignalSchema> = [
		...kernel.signalSchemas.map((row) => ({ ...row, ...kernelOwner, isEffective: true })),
		...listed.flatMap((plugin) =>
			revisionOf(plugin).signalSchemas.flatMap((row) => {
				const policy = row.audiencePolicy;
				if (policy.kind !== "related_users") {
					return [{ ...row, ...pluginOwner(plugin), isEffective: plugin.isDefinitionEffective }];
				}
				const relationship = relationshipOf(plugin, policy.relationshipSchemaSlug);
				return relationship
					? [
							{
								...row,
								...pluginOwner(plugin),
								isEffective: plugin.isDefinitionEffective && relationship.isEffective,
							},
						]
					: [];
			}),
		),
	];
	const savedViews: Array<CatalogSavedView> = [
		...kernel.savedViews.map((row) => ({ ...row, ...kernelOwner, isEffective: true })),
		...listed.flatMap((plugin) =>
			revisionOf(plugin).savedViews.map((row) =>
				Object.assign({}, row, pluginOwner(plugin), { isEffective: plugin.isDefinitionEffective }),
			),
		),
	];
	const calendarSources = listed.flatMap((plugin) =>
		revisionOf(plugin).calendarSources.map((row) =>
			Object.assign({}, row, pluginOwner(plugin), { isEffective: plugin.isDefinitionEffective }),
		),
	);
	const folds = listed.flatMap((plugin) =>
		revisionOf(plugin).sections.folds.map((fold): CatalogFold => {
			const resolved = Object.assign({}, fold, {
				pluginId: plugin.pluginId,
				pluginRevisionId: plugin.activeRevisionId,
				isEffective: plugin.isDefinitionEffective,
				packagePluginIds: new Map(
					[fold.subject, ...fold.events, ...fold.entityProperties].flatMap(({ owner }) => {
						if (owner.kind !== "package") {
							return [];
						}
						const dependency = listed.find(isReadyPackage(owner));
						return dependency ? [[pluginPackageKey(owner), dependency.pluginId] as const] : [];
					}),
				),
			});
			return Object.assign(resolved, {
				unresolved: unresolvedFold(resolved, entitySchemas, eventSchemas),
			});
		}),
	);
	return {
		folds,
		userId,
		plugins,
		savedViews,
		eventSchemas,
		entitySchemas,
		signalSchemas,
		calendarSources,
		relationshipSchemas,
	};
};

const resolveGlobalCatalog = (
	plugins: ReadonlyArray<GlobalPlugin>,
	kernel: RevisionCatalog,
	revisions: ReadonlyMap<string, RevisionCatalog>,
): GlobalCatalog => {
	const owned = plugins.map((plugin) => ({
		revision: revisions.get(plugin.activeRevisionId) ?? emptyRevision,
		owner: {
			pluginId: plugin.pluginId,
			packageId: plugin.packageId,
			pluginScope: "system" as const,
		},
	}));
	const withKernel = <Row>(
		rows: (revision: RevisionCatalog) => ReadonlyArray<Row>,
	): Array<Row & Owner & Effective> => [
		...rows(kernel).map((row) => Object.assign({}, row, kernelOwner, { isEffective: true })),
		...owned.flatMap(({ owner, revision }) =>
			rows(revision).map((row) => Object.assign({}, row, owner, { isEffective: true })),
		),
	];
	return {
		plugins,
		savedViews: withKernel(({ savedViews }) => savedViews),
		eventSchemas: withKernel(({ eventSchemas }) => eventSchemas),
		entitySchemas: withKernel(({ entitySchemas }) => entitySchemas),
		signalSchemas: withKernel(({ signalSchemas }) => signalSchemas),
		relationshipSchemas: withKernel(({ relationshipSchemas }) => relationshipSchemas),
		calendarSources: owned.flatMap(({ owner, revision }) =>
			revision.calendarSources.map((row) => ({ ...row, ...owner, isEffective: true })),
		),
	};
};

const revisionCacheLimit = 256;

const scopedUserPlugins = writeState(() => new Map<string, ReadonlyArray<UserPlugin>>());

type RunUserPluginsSlot = {
	readonly userId: string;
	plugins: undefined | ReadonlyArray<UserPlugin>;
};

/**
 * One sandbox run's snapshot of its user's installed plugins, which its host calls' `DefinitionCatalog`
 * reads share. SQL reads, including the catalog views, see committed installations instead.
 */
export const RunUserPlugins = Context.Reference<null | RunUserPluginsSlot>(
	"@ryot-io/kernel-backend/modules/definitions/catalog/RunUserPlugins",
	{ defaultValue: () => null },
);

export const runUserPlugins = (userId: string): RunUserPluginsSlot => ({
	userId,
	plugins: undefined,
});

/**
 * Resolves the definitions each user sees from their installations and the definitions of the revisions those
 * installations run. Revisions never change, so their definitions are kept by revision ID; the kernel's are kept
 * until `replaceKernel` rewrites them, which only boot and tests do.
 */
export class DefinitionCatalog extends Context.Service<DefinitionCatalog>()(
	"@ryot-io/kernel-backend/modules/definitions/catalog/DefinitionCatalog",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const revisions = new Map<string, RevisionCatalog>();
			let kernel: null | RevisionCatalog = null;

			const loadRevisions = Effect.fn("DefinitionCatalog.loadRevisions")(function* (
				ids: ReadonlyArray<null | string>,
			) {
				const loaded = new Map<null | string, RevisionCatalog>();
				if (ids.length === 0) {
					return loaded;
				}
				const entitySchemas = yield* session.run((db) =>
					db
						.select()
						.from(schema.definitionEntitySchema)
						.where(revisionWhere(schema.definitionEntitySchema.pluginRevisionId, ids))
						.orderBy(asc(schema.definitionEntitySchema.position)),
				);
				const eventSchemas = yield* session.run((db) =>
					db
						.select({
							...getTableColumns(schema.definitionEventSchema),
							entitySchemaSlug: schema.definitionEntitySchema.slug,
							pluginRevisionId: schema.definitionEntitySchema.pluginRevisionId,
						})
						.from(schema.definitionEventSchema)
						.innerJoin(
							schema.definitionEntitySchema,
							eq(schema.definitionEntitySchema.id, schema.definitionEventSchema.entitySchemaId),
						)
						.where(revisionWhere(schema.definitionEntitySchema.pluginRevisionId, ids))
						.orderBy(asc(schema.definitionEventSchema.position)),
				);
				const relationshipSchemas = yield* session.run((db) =>
					db
						.select()
						.from(schema.definitionRelationshipSchema)
						.where(revisionWhere(schema.definitionRelationshipSchema.pluginRevisionId, ids))
						.orderBy(asc(schema.definitionRelationshipSchema.position)),
				);
				const signalSchemas = yield* session.run((db) =>
					db
						.select()
						.from(schema.definitionSignalSchema)
						.where(revisionWhere(schema.definitionSignalSchema.pluginRevisionId, ids))
						.orderBy(asc(schema.definitionSignalSchema.position)),
				);
				const savedViews = yield* session.run((db) =>
					db
						.select()
						.from(schema.definitionSavedView)
						.where(revisionWhere(schema.definitionSavedView.pluginRevisionId, ids))
						.orderBy(asc(schema.definitionSavedView.position)),
				);
				const revisionIds = ids.filter((id) => id !== null);
				const pluginRows = revisionIds.length > 0;
				const calendarSources = pluginRows
					? yield* session.run((db) =>
							db
								.select()
								.from(schema.definitionCalendarSource)
								.where(inArray(schema.definitionCalendarSource.pluginRevisionId, revisionIds))
								.orderBy(asc(schema.definitionCalendarSource.position)),
						)
					: [];
				const sections = pluginRows
					? yield* session.run((db) =>
							db
								.select({
									id: schema.pluginRevision.id,
									hooks: schema.pluginRevision.hooks,
									folds: schema.pluginRevision.folds,
									client: schema.pluginRevision.client,
									queries: schema.pluginRevision.queries,
									scripts: schema.pluginRevision.scripts,
									workflows: schema.pluginRevision.workflows,
									configSchema: schema.pluginRevision.configSchema,
									signalSchemas: schema.pluginRevision.signalSchemas,
									oauthProviders: schema.pluginRevision.oauthProviders,
									startingPoints: schema.pluginRevision.startingPoints,
									agentInstructions: schema.pluginRevision.agentInstructions,
									userSettingsSchema: schema.pluginRevision.userSettingsSchema,
								})
								.from(schema.pluginRevision)
								.where(inArray(schema.pluginRevision.id, revisionIds)),
						)
					: [];
				const entities = groupByRevision(entitySchemas);
				const events = groupByRevision(eventSchemas);
				const relationships = groupByRevision(relationshipSchemas);
				const signals = groupByRevision(signalSchemas);
				const views = groupByRevision(savedViews);
				const calendars = groupByRevision(calendarSources);
				for (const id of ids) {
					const declared = sections.find((section) => section.id === id);
					loaded.set(id, {
						savedViews: views.get(id) ?? [],
						eventSchemas: events.get(id) ?? [],
						signalSchemas: signals.get(id) ?? [],
						entitySchemas: entities.get(id) ?? [],
						calendarSources: calendars.get(id) ?? [],
						sections: declared ?? emptyRevision.sections,
						relationshipSchemas: relationships.get(id) ?? [],
					});
				}
				return loaded;
			});

			const catalogs = Effect.fn("DefinitionCatalog.revisions")(function* (
				ids: ReadonlyArray<string>,
			) {
				const missing = [...new Set(ids)].filter((id) => !revisions.has(id));
				const wanted: Array<null | string> = kernel === null ? [null, ...missing] : missing;
				const loaded = yield* loadRevisions(wanted);
				for (const [id, revision] of loaded) {
					if (id === null) {
						kernel = revision;
						continue;
					}
					const oldest = revisions.keys().next();
					if (revisions.size >= revisionCacheLimit && !oldest.done) {
						revisions.delete(oldest.value);
					}
					revisions.set(id, revision);
				}
				const result = new Map<string, RevisionCatalog>();
				for (const id of ids) {
					result.set(id, revisions.get(id) ?? loaded.get(id) ?? emptyRevision);
				}
				return { revisions: result, kernel: kernel ?? emptyRevision };
			});

			const listUserPlugins = Effect.fn("DefinitionCatalog.listUserPlugins")(function* (
				userId?: string,
			) {
				return yield* session.run((db) =>
					db
						.select({
							...getTableColumns(schema.userPlugin),
							isAccountDisabled: sql<boolean>`${schema.user.disabledAt} is not null`,
						})
						.from(schema.userPlugin)
						.innerJoin(schema.user, eq(schema.user.id, schema.userPlugin.userId))
						.where(userId === undefined ? undefined : eq(schema.userPlugin.userId, userId))
						.orderBy(
							asc(schema.userPlugin.userId),
							asc(schema.userPlugin.sortOrder),
							asc(schema.userPlugin.packageId),
						),
				);
			});

			/**
			 * Reads a user's installed plugins, once per write scope when given one. A transaction reads
			 * them under the user's ingestion fence, which it holds to its end, so no installation change
			 * makes its reading stale.
			 */
			const userPlugins = (userId: string, scope?: WriteScope) =>
				Effect.flatMap(RunUserPlugins, (run) => {
					const load = listUserPlugins(userId);
					if (scope) {
						const known = scopedUserPlugins(scope);
						const read = known.get(userId);
						if (read) {
							return Effect.succeed(read);
						}
						return Effect.tap(
							scope instanceof WriteTransaction
								? Effect.andThen(lockPluginIngestionShared(session, [userId], scope), load)
								: load,
							(plugins) => Effect.sync(() => known.set(userId, plugins)),
						);
					}
					if (run?.userId !== userId) {
						return load;
					}
					return run.plugins === undefined
						? Effect.tap(load, (plugins) =>
								Effect.sync(() => {
									run.plugins = plugins;
								}),
							)
						: Effect.succeed(run.plugins);
				});

			const forUser = Effect.fn("DefinitionCatalog.forUser")(function* (
				userId: string,
				scope?: WriteScope,
			) {
				const plugins = yield* userPlugins(userId, scope);
				const resolved = yield* catalogs(plugins.map(({ activeRevisionId }) => activeRevisionId));
				return resolveUserCatalog(userId, plugins, resolved.kernel, resolved.revisions);
			});

			const globalPlugins = Effect.fn("DefinitionCatalog.globalPlugins")(function* () {
				const rows = yield* session.run((db) =>
					db
						.select({
							pluginId: schema.plugin.id,
							packageId: schema.plugin.packageId,
							activeRevisionId: schema.plugin.activeRevisionId,
							configRevisionId: schema.plugin.environmentConfigRevisionId,
							isExecutable: sql<boolean>`coalesce(${schema.pluginConfigRevision.ownerUserId} is null and ${schema.pluginConfigRevision.encryptedPayload} is not null, false)`,
						})
						.from(schema.plugin)
						.leftJoin(
							schema.pluginConfigRevision,
							eq(schema.pluginConfigRevision.id, schema.plugin.environmentConfigRevisionId),
						)
						.where(and(isNull(schema.plugin.ownerId), eq(schema.plugin.status, "active")))
						.orderBy(asc(schema.plugin.packageId)),
				);
				return rows.flatMap(({ activeRevisionId, ...row }) =>
					activeRevisionId === null ? [] : [{ ...row, activeRevisionId }],
				);
			});

			const global = Effect.fn("DefinitionCatalog.global")(function* () {
				const plugins = yield* globalPlugins();
				const resolved = yield* catalogs(plugins.map(({ activeRevisionId }) => activeRevisionId));
				return resolveGlobalCatalog(plugins, resolved.kernel, resolved.revisions);
			});

			const revision = Effect.fn("DefinitionCatalog.revision")(function* (revisionId: string) {
				return (yield* catalogs([revisionId])).revisions.get(revisionId) ?? emptyRevision;
			});

			const queryRevision = Effect.fn("DefinitionCatalog.queryRevision")(function* (
				userId: string,
				reference: PluginPackageReference,
				context?: { readonly pluginId: string; readonly pluginRevisionId: string },
			) {
				const installed = (yield* userPlugins(userId)).find(isReadyPackage(reference));
				if (!installed) {
					return null;
				}
				return {
					pluginId: PluginId.make(installed.pluginId),
					revisionId:
						context?.pluginId === installed.pluginId
							? context.pluginRevisionId
							: installed.activeRevisionId,
				};
			});

			const declaredQuery = Effect.fn("DefinitionCatalog.declaredQuery")(function* (
				userId: string,
				reference: PluginPackageReference,
				query: string,
				context?: { readonly pluginId: string; readonly pluginRevisionId: string },
			) {
				const pin = yield* queryRevision(userId, reference, context);
				if (!pin) {
					return null;
				}
				const declaration = (yield* revision(pin.revisionId)).sections.queries?.[query];
				const resolved = declaration && resolveDeclaredQuery(pin.pluginId, declaration);
				return resolved ? { ...pin, query: resolved } : null;
			});

			return {
				global,
				forUser,
				revision,
				userPlugins,
				declaredQuery,
				queryRevision,
				globalPlugins,
				listUserPlugins,
				replaceKernel: Effect.sync(() => {
					kernel = null;
				}),
				kernel: Effect.map(catalogs([]), (resolved) => resolved.kernel),
				revisions: (ids: ReadonlyArray<string>) =>
					Effect.map(
						catalogs(ids),
						({ revisions: resolved }) =>
							(id: string) =>
								resolved.get(id) ?? emptyRevision,
					),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
