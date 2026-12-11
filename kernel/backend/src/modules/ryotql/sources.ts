import type { DbError } from "@ryot-io/contract/errors";
import { ownerIdentityReference } from "@ryot-io/contract/modules/plugins/references";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { resolvePluginDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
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
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { type DefinitionReadContext, isOwnDraftRevision } from "#modules/definitions/read-context";
import { DefinitionRepository } from "#modules/definitions/repository";
import { PageAuthoringRepository } from "#modules/pages/authoring/repository";
import { pageQueryDocument } from "#modules/pages/query-document";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import { plugin } from "#schema/tables/combined";

import type { RyotQLAuthorityScope } from "./catalog";

type ResolvedSource = {
	readonly identity: string;
	readonly document: RyotQLDocument;
	readonly selectedQuery?: string | undefined;
	readonly values: Omit<ExecutionRequest, "source">;
	/** The plugin revision whose declarations the source's document reads in place of its plugin's. */
	readonly definitionContext?: DefinitionReadContext;
};
const unavailable = (kind: ExecutionSource["kind"]) =>
	new RyotQLBadRequest({ reason: { kind, code: "source-unavailable" } });

export class RyotQLSources extends Context.Service<RyotQLSources>()(
	"@ryot-io/kernel-backend/modules/ryotql/sources/RyotQLSources",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const savedViews = yield* SavedViewsRepository;
			const pages = yield* PageAuthoringRepository;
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
				if (!declaration) {
					return { declared: null, definitionContext };
				}
				const document = resolvePluginDocument(definitionContext.pluginId, declaration.document);
				return {
					definitionContext,
					declared: Result.isSuccess(document)
						? { document: document.success, entitlement: declaration.entitlement }
						: null,
				};
			});
			const resolve = Effect.fn("RyotQLSources.resolve")(function* (
				scope: RyotQLAuthorityScope,
				source: ExecutionSource,
			): Effect.fn.Return<ResolvedSource, DbError | RyotQLBadRequest> {
				if (source.kind === "inline") {
					if (source.query !== undefined && !Object.hasOwn(source.document.queries, source.query)) {
						return yield* unavailable("inline");
					}
					return {
						values: {},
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
					if (!declaration) {
						return yield* unavailable("plugin");
					}
					const document = yield* Effect.fromResult(
						resolvePluginDocument(scope.pluginId, declaration.document),
					).pipe(Effect.mapError(() => unavailable("plugin")));
					return {
						document,
						values: {},
						identity: stableStringify({ source, document, revision: scope.pluginRevisionId }),
					};
				}
				if (scope.type !== "user") {
					return yield* unavailable(source.kind);
				}

				if (source.kind === "plugin-draft") {
					const draft = yield* draftQuery(scope.userId, source);
					const inner = source.source;
					if (inner.kind === "plugin") {
						if (!draft?.declared) {
							return yield* unavailable("plugin-draft");
						}
						const { document } = draft.declared;
						return {
							document,
							values: {},
							definitionContext: draft.definitionContext,
							identity: stableStringify({ source, document }),
						};
					}
					if (
						!draft ||
						(inner.query !== undefined && !Object.hasOwn(inner.document.queries, inner.query))
					) {
						return yield* unavailable("plugin-draft");
					}
					return {
						values: {},
						document: inner.document,
						selectedQuery: inner.query,
						identity: stableStringify(source),
						definitionContext: draft.definitionContext,
					};
				}

				if (source.kind === "page-preview") {
					const page = yield* pages.findCompiledDraft(UserId.make(scope.userId), source);
					if (!page) {
						return yield* unavailable("page-preview");
					}
					const document = yield* pageQueryDocument(
						catalogs,
						scope.userId,
						page.draftDefinition,
					).pipe(Effect.mapError(() => unavailable("page-preview")));
					if (!Object.hasOwn(document.queries, source.query)) {
						return yield* unavailable("page-preview");
					}
					return {
						document,
						values: {},
						selectedQuery: source.query,
						identity: stableStringify({ source, document }),
					};
				}

				if (source.kind === "page") {
					const page = yield* pages.find(UserId.make(scope.userId), source.pageId);
					if (
						!page?.publishedDefinition ||
						page.publishedRevision === null ||
						page.publishedArtifactHash === null
					) {
						return yield* unavailable("page");
					}
					const document = yield* pageQueryDocument(
						catalogs,
						scope.userId,
						page.publishedDefinition,
					).pipe(Effect.mapError(() => unavailable("page")));
					if (!Object.hasOwn(document.queries, source.query)) {
						return yield* unavailable("page");
					}
					return {
						document,
						values: {},
						selectedQuery: source.query,
						identity: stableStringify({
							source,
							document,
							revision: page.publishedRevision,
							definitionHash: page.publishedDefinitionHash,
						}),
					};
				}
				if (source.kind === "savedView") {
					const view = yield* savedViews.findByReference(
						UserId.make(scope.userId),
						source.reference,
					);
					let query = view?.dataSources?.queries[source.query];
					if (!view || !query || view.isHidden || !view.dataSources) {
						return yield* unavailable("savedView");
					}
					let document = view.dataSources;
					if (
						view.renderer.kind === "kernel" &&
						(view.renderer.name === "entity-browser" || view.renderer.name === "collection-browser")
					) {
						const settings = yield* Schema.decodeUnknownEffect(EntityBrowserSavedViewSettings)(
							view.settings,
						).pipe(Effect.mapError(() => unavailable("savedView")));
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
				if (!declared) {
					return yield* unavailable("plugin");
				}
				return {
					values: {},
					document: declared.document,
					identity: stableStringify({
						source,
						document: declared.document,
						revisionId: declared.revisionId,
					}),
				};
			});
			const entitySource = Effect.fn("RyotQLSources.entitySource")(function* (
				scope: RyotQLAuthorityScope,
				reference: string,
			) {
				if (scope.type !== "user") {
					return yield* unavailable("savedView");
				}
				const source = yield* Effect.fromResult(decodeEntitySourceReference(reference)).pipe(
					Effect.mapError(() => unavailable("savedView")),
				);
				if (source.kind === "collection") {
					const revision = yield* collections.getOrderRevision(
						source.collectionId,
						UserId.make(scope.userId),
					);
					if (revision === null) {
						return yield* unavailable("savedView");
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
					return yield* unavailable("savedView");
				}
				const settings = yield* Schema.decodeUnknownEffect(EntityBrowserSavedViewSettings)(
					view.settings,
				).pipe(Effect.mapError(() => unavailable("savedView")));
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
		Layer.provide(PageAuthoringRepository.layer),
		Layer.provide(CollectionsRepository.layer),
		Layer.provide(DefinitionRepository.layer),
		Layer.provide(DefinitionCatalog.layer),
	);
}
