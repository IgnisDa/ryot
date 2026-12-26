import type { DbError } from "@ryot-io/contract/errors";
import type { NamedQuery, RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import { decodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import type { ExecutionRequest, ExecutionSource } from "@ryot-io/contract/modules/ryotql/request";
import {
	EntityBrowserSavedViewSettings,
	ResultsTableSavedViewSettings,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { EntityId, PluginId, PluginRevisionId, UserId } from "@ryot-io/contract/schema/brands";
import type { Entitlement } from "@ryot-io/contract/schema/entitlement";
import { column, table } from "@ryot-io/ryotql";
import { membershipCollectionIds, type MembershipSource } from "@ryot-io/ryotql-recipes/controls";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { and as sqlAnd, eq } from "drizzle-orm";
import { Context, Effect, Layer, Result, Schema } from "effect";

import { collectionMembershipSchema } from "#modules/collections/fields";
import { CollectionsRepository } from "#modules/collections/repository";
import {
	DefinitionCatalog,
	type ResolvedDeclaredQuery,
	resolveDeclaredQuery,
} from "#modules/definitions/catalog";
import { type DefinitionReadContext, isOwnDraftRevision } from "#modules/definitions/read-context";
import { DefinitionRepository } from "#modules/definitions/repository";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import { plugin } from "#schema/tables/combined";

import type { RyotQLAuthorityScope } from "./catalog";
import { sourceUnavailable } from "./errors";

export type ScriptSource = {
	readonly pin: QueryPin;
	readonly kind: "script";
	readonly identity: string;
	readonly declaration: Extract<ResolvedDeclaredQuery, { readonly kind: "script" }>;
};

type QueryPin = {
	readonly draft: boolean;
	readonly pluginId: PluginId;
	readonly revisionId: PluginRevisionId;
};

type SavedViewResult =
	| { readonly kind: "count" }
	| { readonly kind: "ids"; readonly rowKeys: readonly string[] }
	| { readonly entityAlias: string; readonly kind: "ids" | "count" };

export const projectSavedViewResult = (query: NamedQuery, result: SavedViewResult): NamedQuery => {
	if (query.output.type !== "rows") {
		return query;
	}
	const id =
		"entityAlias" in result ? column(table("entity", result.entityAlias), "id") : undefined;
	if (result.kind === "count") {
		return {
			...query,
			output: {
				type: "aggregate",
				measures: [
					{
						key: "count",
						aggregation: id ? { expr: id, function: "countDistinct" } : { function: "count" },
					},
				],
			},
		};
	}
	const { include: _, presentation: _presentation, ...output } = query.output;
	return {
		...query,
		output: {
			...output,
			pagination: { limit: 100 },
			fields:
				"rowKeys" in result
					? output.fields.filter((field) => "key" in field && result.rowKeys.includes(field.key))
					: [{ key: "id", expr: column(table("entity", result.entityAlias), "id") }],
		},
	};
};

export type ResolvedSource = ScriptSource | DocumentSource;

export type DocumentSource = {
	readonly pin?: QueryPin;
	readonly kind: "document";
	readonly identity: string;
	readonly document: RyotQLDocument;
	readonly result?: SavedViewResult;
	readonly entitlement?: Entitlement;
	readonly selectedQuery?: string | undefined;
	readonly values: Omit<ExecutionRequest, "source">;
	/** The plugin revision whose declarations the source's document reads in place of its plugin's. */
	readonly definitionContext?: DefinitionReadContext;
};

type DeclaredSource = NonNullable<
	Effect.Success<ReturnType<DefinitionCatalog["Service"]["declaredQuery"]>>
>;

const declaredSource = (
	source: ExecutionSource,
	declared: DeclaredSource,
	context: undefined | DefinitionReadContext,
): ResolvedSource => {
	const { query, pluginId, revisionId } = declared;
	const pin = {
		pluginId,
		revisionId: PluginRevisionId.make(revisionId),
		draft: context?.draft === true && context.pluginId === pluginId,
	};
	if (query.kind === "script") {
		return {
			pin,
			kind: "script",
			declaration: query,
			identity: stableStringify({ source, revisionId }),
		};
	}
	return {
		pin,
		values: {},
		kind: "document",
		...(query.entitlement === undefined ? {} : { entitlement: query.entitlement }),
		document: query.document,
		identity: stableStringify({ source, revisionId, document: query.document }),
		...(context === undefined ? {} : { definitionContext: context }),
	};
};

export class RyotQLSources extends Context.Service<RyotQLSources>()(
	"@ryot-io/kernel-backend/modules/ryotql/sources/RyotQLSources",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const savedViews = yield* SavedViewsRepository;
			const catalogs = yield* DefinitionCatalog;
			const collections = yield* CollectionsRepository;
			/**
			 * The owner's current workspace build a draft source reads, with the declaration of its plugin
			 * query, or null once the build is no longer that draft's.
			 */
			const draftQuery = Effect.fn("RyotQLSources.draftQuery")(function* (
				userId: string,
				source: Extract<ExecutionSource, { readonly kind: "plugin-draft" }>,
			) {
				const definitionContext = {
					draft: true,
					pluginId: PluginId.make(source.pluginId),
					pluginRevisionId: PluginRevisionId.make(source.revisionId),
				} as const;
				const [owner] = yield* session.run((db) =>
					db
						.select({ packageId: plugin.packageId })
						.from(plugin)
						.where(
							sqlAnd(
								eq(plugin.id, source.pluginId),
								isOwnDraftRevision(definitionContext, userId, source.draftRevision),
							),
						)
						.limit(1),
				);
				if (!owner) {
					return null;
				}
				const inner = source.source;
				if (inner.kind !== "plugin") {
					return { declared: null, definitionContext };
				}
				if (inner.scope !== "user" || inner.packageId !== owner.packageId) {
					return {
						definitionContext,
						declared: yield* catalogs.declaredQuery(userId, inner, inner.query, definitionContext),
					};
				}
				const declaration = (yield* catalogs.revision(source.revisionId)).sections.queries?.[
					inner.query
				];
				const query = declaration && resolveDeclaredQuery(definitionContext.pluginId, declaration);
				return {
					definitionContext,
					declared: query && {
						query,
						pluginId: definitionContext.pluginId,
						revisionId: definitionContext.pluginRevisionId,
					},
				};
			});
			const savedViewSource = Effect.fnUntraced(function* (
				view: Effect.Success<ReturnType<typeof savedViews.findByReference>>,
				source: Extract<ExecutionSource, { kind: "savedView" }>,
			): Effect.fn.Return<DocumentSource, RyotQLBadRequest> {
				const document = view?.dataSources;
				if (!view || view.isHidden || !document || !Object.hasOwn(document.queries, source.query)) {
					return yield* sourceUnavailable("savedView");
				}
				let result: undefined | SavedViewResult;
				if (source.result !== undefined) {
					if (
						view.renderer.kind !== "kernel" ||
						document.queries[source.query]?.output.type !== "rows"
					) {
						return yield* sourceUnavailable("savedView");
					}
					if (
						view.renderer.name === "entity-browser" ||
						view.renderer.name === "collection-browser"
					) {
						const settings = yield* Schema.decodeUnknownEffect(EntityBrowserSavedViewSettings)(
							view.settings,
						).pipe(Effect.mapError(() => sourceUnavailable("savedView")));
						if (
							source.query !== settings.sourceName &&
							!(source.query === "librarySearch" && source.result === "count")
						) {
							return yield* sourceUnavailable("savedView");
						}
						result = { kind: source.result, entityAlias: settings.subject.entityAlias };
					} else if (view.renderer.name === "results-table") {
						const settings = yield* Schema.decodeUnknownEffect(ResultsTableSavedViewSettings)(
							view.settings,
						).pipe(Effect.mapError(() => sourceUnavailable("savedView")));
						if (source.query !== settings.sourceName) {
							return yield* sourceUnavailable("savedView");
						}
						result =
							source.result === "count"
								? { kind: "count" }
								: { kind: "ids", rowKeys: settings.rowKeyFields };
					} else {
						return yield* sourceUnavailable("savedView");
					}
				}
				return {
					document,
					kind: "document",
					selectedQuery: source.query,
					...(result === undefined ? {} : { result }),
					identity: stableStringify({
						source,
						revision: view.revision,
						document: view.dataSources,
					}),
					values: {
						arguments: view.arguments,
						...(view.filter === undefined ? {} : { filter: view.filter }),
						...(view.sort === undefined ? {} : { sort: view.sort }),
					},
				};
			});
			const resolve = Effect.fn("RyotQLSources.resolve")(function* (
				scope: RyotQLAuthorityScope,
				source: ExecutionSource,
			): Effect.fn.Return<ResolvedSource, DbError | RyotQLBadRequest> {
				if (source.kind === "inline") {
					if (source.query !== undefined && !Object.hasOwn(source.document.queries, source.query)) {
						return yield* sourceUnavailable("inline");
					}
					return {
						values: {},
						kind: "document",
						document: source.document,
						selectedQuery: source.query,
						identity: stableStringify(source),
					};
				}
				if (
					scope.type === "plugin" &&
					source.kind === "plugin" &&
					source.scope === "system" &&
					source.packageId === scope.packageId
				) {
					const declaration = (yield* catalogs.revision(scope.pluginRevisionId)).sections.queries?.[
						source.query
					];
					const query = declaration && resolveDeclaredQuery(scope.pluginId, declaration);
					if (!query) {
						return yield* sourceUnavailable("plugin");
					}
					return declaredSource(
						source,
						{ query, pluginId: scope.pluginId, revisionId: scope.pluginRevisionId },
						undefined,
					);
				}
				if (scope.type !== "user") {
					return yield* sourceUnavailable(source.kind);
				}

				if (source.kind === "plugin-draft") {
					const draft = yield* draftQuery(scope.userId, source);
					const inner = source.source;
					if (inner.kind === "plugin") {
						if (!draft?.declared) {
							return yield* sourceUnavailable("plugin-draft");
						}
						return declaredSource(source, draft.declared, draft.definitionContext);
					}
					if (
						!draft ||
						(inner.query !== undefined && !Object.hasOwn(inner.document.queries, inner.query))
					) {
						return yield* sourceUnavailable("plugin-draft");
					}
					return {
						values: {},
						kind: "document",
						document: inner.document,
						selectedQuery: inner.query,
						identity: stableStringify(source),
						definitionContext: draft.definitionContext,
					};
				}

				if (source.kind === "savedView") {
					return yield* savedViewSource(
						yield* savedViews.findByReference(UserId.make(scope.userId), source.reference),
						source,
					);
				}
				const declared = yield* catalogs.declaredQuery(
					scope.userId,
					source,
					source.query,
					scope.definitionContext,
				);
				if (
					!declared ||
					(scope.plugins !== undefined && !scope.plugins.includes(declared.pluginId))
				) {
					return yield* sourceUnavailable("plugin");
				}
				return declaredSource(source, declared, scope.definitionContext);
			});
			const isCurrentRevision = Effect.fn("RyotQLSources.isCurrentRevision")(function* (
				scope: RyotQLAuthorityScope,
				source: ExecutionSource,
				resolved: ResolvedSource,
			) {
				if (scope.type !== "user") {
					return true;
				}
				const context =
					source.kind === "plugin-draft"
						? {
								draft: true as const,
								pluginId: PluginId.make(source.pluginId),
								pluginRevisionId: PluginRevisionId.make(source.revisionId),
							}
						: scope.definitionContext;
				if (context?.draft) {
					const [draft] = yield* session.run((db) =>
						db
							.select({ id: plugin.id })
							.from(plugin)
							.where(
								sqlAnd(
									eq(plugin.id, context.pluginId),
									isOwnDraftRevision(
										context,
										scope.userId,
										source.kind === "plugin-draft" ? source.draftRevision : undefined,
									),
								),
							)
							.limit(1),
					);
					if (!draft) {
						return false;
					}
				}
				const inner = source.kind === "plugin-draft" ? source.source : source;
				if (
					inner.kind === "plugin" &&
					resolved.pin !== undefined &&
					!(source.kind === "plugin-draft" && resolved.pin.draft)
				) {
					const pin = yield* catalogs.queryRevision(scope.userId, inner, context);
					return (
						pin?.pluginId === resolved.pin.pluginId && pin.revisionId === resolved.pin.revisionId
					);
				}
				return true;
			});
			const entitySource = Effect.fn("RyotQLSources.entitySource")(function* (
				scope: RyotQLAuthorityScope,
				reference: string,
			) {
				if (scope.type !== "user") {
					return yield* sourceUnavailable("savedView");
				}
				const source = yield* Effect.fromResult(decodeEntitySourceReference(reference)).pipe(
					Effect.mapError(() => sourceUnavailable("savedView")),
				);
				if (source.kind === "collection") {
					const revision = yield* collections.getOrderRevision(
						source.collectionId,
						UserId.make(scope.userId),
					);
					if (revision === null) {
						return yield* sourceUnavailable("savedView");
					}
					return { revision, id: source.collectionId, kind: "collection" as const };
				}
				const view = yield* savedViews.findByReference(UserId.make(scope.userId), source.reference);
				if (
					!view ||
					view.isHidden ||
					view.renderer.kind !== "kernel" ||
					view.renderer.name !== "entity-browser"
				) {
					return yield* sourceUnavailable("savedView");
				}
				const settings = yield* Schema.decodeUnknownEffect(EntityBrowserSavedViewSettings)(
					view.settings,
				).pipe(Effect.mapError(() => sourceUnavailable("savedView")));
				const savedView = {
					kind: "savedView" as const,
					query: settings.sourceName,
					reference: source.reference,
				};
				return {
					kind: "savedView" as const,
					subjectAlias: settings.subject.entityAlias,
					resolved: yield* savedViewSource(view, savedView),
				};
			});

			const membershipSources = Effect.fn("RyotQLSources.membershipSources")(function* (
				scope: RyotQLAuthorityScope,
				document: Pick<RyotQLDocument, "queries" | "controls">,
				argumentsValue: Readonly<Record<string, unknown>>,
			): Effect.fn.Return<readonly MembershipSource[], DbError> {
				if (scope.type !== "user") {
					return [];
				}
				const sources: MembershipSource[] = [];
				for (const collectionId of membershipCollectionIds(document, argumentsValue)) {
					const collection = yield* collections.getCollectionById(
						EntityId.make(collectionId),
						UserId.make(scope.userId),
					);
					if (!collection) {
						continue;
					}
					const schema = collectionMembershipSchema(
						isObjectRecord(collection.properties)
							? collection.properties["membershipFields"]
							: undefined,
					);
					if (Result.isSuccess(schema)) {
						sources.push({ collectionId, propertiesSchema: schema.success });
					}
				}
				return sources;
			});
			return { resolve, entitySource, isCurrentRevision, membershipSources };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(SavedViewsRepository.layer),
		Layer.provide(CollectionsRepository.layer),
		Layer.provide(DefinitionRepository.layer),
		Layer.provide(DefinitionCatalog.layer),
	);
}
