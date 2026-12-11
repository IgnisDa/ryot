import type { DbError } from "@ryot-io/contract/errors";
import { ownerIdentityReference } from "@ryot-io/contract/modules/plugins/references";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import { decodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import type { ExecutionRequest, ExecutionSource } from "@ryot-io/contract/modules/ryotql/request";
import { EntityBrowserSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import { EntityId, PluginId, PluginRevisionId, UserId } from "@ryot-io/contract/schema/brands";
import { and, entitySchemaPredicate, or, table } from "@ryot-io/ryotql";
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
	readonly kind: "script";
	readonly identity: string;
	readonly declaration: Extract<ResolvedDeclaredQuery, { readonly kind: "script" }>;
	readonly pin: {
		readonly draft: boolean;
		readonly pluginId: PluginId;
		readonly revisionId: PluginRevisionId;
	};
};

export type DocumentSource = {
	readonly kind: "document";
	readonly identity: string;
	readonly document: RyotQLDocument;
	readonly selectedQuery?: string | undefined;
	readonly values: Omit<ExecutionRequest, "source">;
	/** The plugin revision whose declarations the source's document reads in place of its plugin's. */
	readonly definitionContext?: DefinitionReadContext;
};

type ResolvedSource = ScriptSource | DocumentSource;

type DeclaredSource = NonNullable<
	Effect.Success<ReturnType<DefinitionCatalog["Service"]["declaredQuery"]>>
>;

export const declaredSource = (
	source: ExecutionSource,
	declared: DeclaredSource,
	context: undefined | DefinitionReadContext,
): ResolvedSource => {
	const { query, pluginId, revisionId } = declared;
	if (query.kind === "script") {
		return {
			kind: "script",
			declaration: query,
			identity: stableStringify({ source, revisionId }),
			pin: {
				pluginId,
				revisionId: PluginRevisionId.make(revisionId),
				draft: context?.draft === true && context.pluginId === pluginId,
			},
		};
	}
	return {
		values: {},
		kind: "document",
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
					const view = yield* savedViews.findByReference(
						UserId.make(scope.userId),
						source.reference,
					);
					let query = view?.dataSources?.queries[source.query];
					if (!view || !query || view.isHidden || !view.dataSources) {
						return yield* sourceUnavailable("savedView");
					}
					let document = view.dataSources;
					if (
						view.renderer.kind === "kernel" &&
						(view.renderer.name === "entity-browser" || view.renderer.name === "collection-browser")
					) {
						const settings = yield* Schema.decodeUnknownEffect(EntityBrowserSavedViewSettings)(
							view.settings,
						).pipe(Effect.mapError(() => sourceUnavailable("savedView")));
						const subject = table("entity", settings.subject.entityAlias);
						const guard = or(
							...settings.subject.schemas.map(({ slug, owner }) =>
								entitySchemaPredicate(subject, slug, ownerIdentityReference(owner)),
							),
						);
						query = {
							...query,
							where: and(...(query.where === undefined ? [] : [query.where]), guard),
						};
						document = { ...document, queries: { ...document.queries, [source.query]: query } };
					}
					return {
						document,
						kind: "document",
						selectedQuery: source.query,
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
				return {
					kind: "savedView" as const,
					query: settings.sourceName,
					reference: source.reference,
					subjectAlias: settings.subject.entityAlias,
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
			return { resolve, draftQuery, entitySource, membershipSources };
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
