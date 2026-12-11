import { bindPublicationArguments } from "@ryot-io/contract/modules/publications/bindings";
import type { PublicationDefinition } from "@ryot-io/contract/modules/publications/schemas";
import { PublicationBadRequest } from "@ryot-io/contract/modules/publications/schemas";
import { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import { bindArguments } from "@ryot-io/contract/modules/ryotql/parameters";
import type { VisitorRequest } from "@ryot-io/contract/modules/ryotql/request";
import { EntityBrowserSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { isCurrentServerArtifact } from "@ryot-io/plugin-client-contract";
import { browseExpressionKind } from "@ryot-io/ryotql-recipes/browse-validation";
import {
	kernelPublicationPage,
	PublicationItemDetailField,
} from "@ryot-io/ryotql-recipes/publication-browse";
import { decodeSavedViewCount } from "@ryot-io/ryotql-recipes/saved-views";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer, Result, Schema } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { clientPagePluginRevisions } from "#modules/pages/preparation/composition";
import { PagesService } from "#modules/pages/preparation/service";
import { invalidQuery, RyotQLService } from "#modules/ryotql/service";

import { PUBLICATION_RESULT_BYTES, type PublicationSnapshot } from "./model";
import { publishedPluginDocument } from "./query-document";

const KernelSettings = Schema.Struct({
	browser: EntityBrowserSavedViewSettings,
	itemDetails: Schema.Array(PublicationItemDetailField),
});
const sourceUnavailable = {
	RyotQLBadRequest: () => new PublicationBadRequest({ reason: { code: "source-unavailable" } }),
	RyotQLInternalError: () => new PublicationBadRequest({ reason: { code: "source-unavailable" } }),
};

export const visitorArguments = (
	owner: Readonly<Record<string, JsonValue>>,
	adjustable: readonly string[],
	visitor: VisitorRequest["arguments"] = {},
) =>
	Object.entries(visitor).some(
		([key, value]) =>
			!adjustable.includes(key) &&
			(!Object.hasOwn(owner, key) || !jsonValueEquals(value, owner[key])),
	)
		? Effect.fail(invalidQuery("Visitors can change only the parameters the owner allows"))
		: Effect.succeed({ ...owner, ...visitor });

export class PublicationRuntime extends Context.Service<PublicationRuntime>()(
	"@ryot-io/kernel-backend/modules/publications/runtime/PublicationRuntime",
	{
		make: Effect.gen(function* () {
			const pages = yield* PagesService;
			const catalogs = yield* DefinitionCatalog;
			const ryotql = yield* RyotQLService;
			const resolve = Effect.fn("PublicationRuntime.resolve")(function* (
				userId: UserId,
				definition: PublicationDefinition,
				snapshot?: null | PublicationSnapshot,
			) {
				if (definition.mode === "snapshot" && snapshot === null) {
					return yield* new PublicationBadRequest({ reason: { code: "page-unavailable" } });
				}
				if (snapshot && !isCurrentServerArtifact(snapshot.composition.identity)) {
					return yield* new PublicationBadRequest({ reason: { code: "snapshot-needs-refresh" } });
				}
				if (snapshot) {
					const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(RyotQLResponse))(
						snapshot.result,
					).pipe(Effect.orDie);
					if (Buffer.byteLength(encoded) > PUBLICATION_RESULT_BYTES) {
						return yield* new PublicationBadRequest({
							reason: { code: "snapshot-too-large", limitBytes: PUBLICATION_RESULT_BYTES },
						});
					}
				}
				const prepared = yield* pages
					.preparePublication(userId, definition.page, snapshot ?? undefined)
					.pipe(
						Effect.catchTag("ClientPagePreparationError", (error) =>
							Effect.fail(
								new PublicationBadRequest({
									reason:
										"reference" in error.reason
											? { code: "dependency-unavailable", reference: error.reason.reference }
											: { code: "page-unavailable" },
								}),
							),
						),
					);
				if (snapshot) {
					return { prepared, document: snapshot.document, settings: snapshot.settings };
				}
				if (prepared.route) {
					const { sections } = yield* catalogs.revision(prepared.route.revisionId);
					const document = publishedPluginDocument(
						prepared.route.pluginId,
						sections.queries,
						definition,
					);
					if (
						Object.keys(sections.queries ?? {}).length > 0 &&
						Object.keys(document.queries).length === 0
					) {
						return yield* new PublicationBadRequest({ reason: { code: "source-unavailable" } });
					}
					return { prepared, document, settings: {} };
				}
				const catalog = yield* catalogs.forUser(userId);
				const schemas = [];
				for (const schema of catalog.entitySchemas.filter(
					(candidate) => candidate.isEffective && candidate.pluginScope !== "user",
				)) {
					schemas.push({
						slug: schema.slug,
						browse: schema.browse,
						pluginId: schema.pluginId,
						sortTypes: Object.fromEntries(
							(schema.browse?.fields ?? []).flatMap((entry) => {
								if (entry.kind !== "sort") {
									return [];
								}
								const kind = browseExpressionKind(entry.expression);
								return kind === "text" || kind === "date" || kind === "boolean" || kind === "number"
									? [[entry.key, kind]]
									: [];
							}),
						),
					});
				}
				const [first, ...rest] = schemas;
				if (!first) {
					return yield* new PublicationBadRequest({ reason: { code: "source-unavailable" } });
				}
				const kernel = kernelPublicationPage({ schemas: [first, ...rest] });
				const settings = yield* Schema.encodeEffect(Schema.toCodecJson(KernelSettings))({
					browser: kernel.settings,
					itemDetails: kernel.itemDetails,
				}).pipe(
					Effect.flatMap(Schema.decodeUnknownEffect(Schema.Record(Schema.String, JsonValue))),
					Effect.orDie,
				);
				return { prepared, settings, document: kernel.document };
			});
			const validateBindings = Effect.fn("PublicationRuntime.validateBindings")(function* (
				document: Effect.Success<ReturnType<typeof resolve>>["document"],
				definition: PublicationDefinition,
			) {
				const bound = bindPublicationArguments(document.parameters, definition);
				if (Result.isFailure(bound)) {
					return yield* new PublicationBadRequest({
						reason: { issues: bound.failure, code: "bindings-invalid" },
					});
				}
				return yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, JsonValue))(
					bound.success,
				).pipe(Effect.orDie);
			});
			const capture = Effect.fn("PublicationRuntime.capture")(function* (
				owner: { readonly userId: UserId; readonly language: null | string },
				definition: PublicationDefinition,
			) {
				const resolved = yield* resolve(owner.userId, definition);
				const bound = yield* validateBindings(resolved.document, definition);
				const visitor = { ...owner, plugins: resolved.prepared.plugins };
				const revisions = clientPagePluginRevisions(resolved.prepared.capturedComposition.identity);
				if (definition.mode === "live") {
					if (definition.page.kind === "kernel") {
						yield* ryotql
							.executeDeclared(
								visitor,
								resolved.document,
								{ query: "count", arguments: bound },
								PUBLICATION_RESULT_BYTES,
								revisions,
							)
							.pipe(Effect.catchTags(sourceUnavailable));
					}
					for (const query of Object.keys(resolved.document.queries)) {
						yield* ryotql
							.describeDeclared(visitor, resolved.document, query, bound)
							.pipe(Effect.catchTags(sourceUnavailable));
					}
					return null;
				}
				const argumentsResult = bindArguments(resolved.document.parameters, bound);
				if (Result.isFailure(argumentsResult)) {
					return yield* new PublicationBadRequest({
						reason: { code: "bindings-invalid", issues: argumentsResult.failure },
					});
				}
				const capturedArguments = yield* Schema.decodeUnknownEffect(
					Schema.Record(Schema.String, JsonValue),
				)(argumentsResult.success).pipe(Effect.orDie);
				const result =
					Object.keys(resolved.document.queries).length === 0
						? { data: {} }
						: yield* ryotql
								.executeDeclared(
									visitor,
									resolved.document,
									{ arguments: capturedArguments },
									PUBLICATION_RESULT_BYTES,
									revisions,
								)
								.pipe(
									Effect.catchTags({
										...sourceUnavailable,
										RyotQLBadRequest: (error) =>
											new PublicationBadRequest({
												reason:
													error.reason.code === "result-too-large"
														? { code: "snapshot-too-large", limitBytes: PUBLICATION_RESULT_BYTES }
														: { code: "source-unavailable" },
											}),
									}),
								);
				if (
					Buffer.byteLength(
						yield* Schema.encodeEffect(Schema.fromJsonString(RyotQLResponse))(result).pipe(
							Effect.orDie,
						),
					) > PUBLICATION_RESULT_BYTES
				) {
					return yield* new PublicationBadRequest({
						reason: { code: "snapshot-too-large", limitBytes: PUBLICATION_RESULT_BYTES },
					});
				}
				const count = definition.page.kind === "kernel" ? decodeSavedViewCount(result) : undefined;
				const settings =
					count && Result.isSuccess(count)
						? { ...resolved.settings, itemCount: count.success }
						: resolved.settings;
				yield* pages.retainPublicationComposition(resolved.prepared.capturedComposition);
				return {
					result,
					settings,
					document: resolved.document,
					arguments: capturedArguments,
					composition: resolved.prepared.capturedComposition,
				} satisfies PublicationSnapshot;
			});

			return { resolve, capture, validateBindings };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
