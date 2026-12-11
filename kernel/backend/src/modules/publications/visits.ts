import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { PublicationPrincipalValue } from "@ryot-io/contract/modules/publications/contract";
import {
	type PublicationDefinition,
	PublicationDocumentStale,
	PublicationUnavailable,
	type PublicationUnavailableCode,
	type PublicationVisitorPage,
} from "@ryot-io/contract/modules/publications/schemas";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import type { VisitorRequest } from "@ryot-io/contract/modules/ryotql/request";
import { type PublicationId, UserId } from "@ryot-io/contract/schema/brands";
import { decodeSavedViewCount } from "@ryot-io/ryotql-recipes/saved-views";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Clock, Context, Duration, Effect, Layer, Result } from "effect";

import { managedAssetLocators } from "#modules/assets/storage/locators";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { ClientArtifactGrantService } from "#modules/pages/bundles/grant-service";
import { clientPagePluginRevisions } from "#modules/pages/preparation/composition";
import { PagesService } from "#modules/pages/preparation/service";
import { invalidQuery } from "#modules/ryotql/errors";
import { RyotQLService } from "#modules/ryotql/service";
import type { ScriptSource } from "#modules/ryotql/sources";
import { AppConfig } from "#platform/config/service";
import { isOpaqueTicket } from "#platform/http/opaque-tickets";
import { TransientValues } from "#platform/transient-values";

import { PublicationVisitLimits } from "./limits";
import type { PublicationSnapshot } from "./model";
import {
	manifestQueryDocument,
	manifestQueryRequest,
	manifestQueryResponse,
} from "./query-document";
import { PublicationsRepository } from "./repository";
import { PublicationRuntime, visitorArguments } from "./runtime";
import { PublicationSessions } from "./sessions";

const snapshotRequestMessage = "Snapshot pages accept only their published arguments";
const unavailable = (code: PublicationUnavailableCode) =>
	new PublicationUnavailable({ reason: { code } });

/**
 * The query a live visitor request names. Plugin-route visitors name one manifest query of the
 * published plugin: a script that computes it, or the document part of every query it declares.
 */
const visitorQuery = (
	definition: PublicationDefinition,
	document: RyotQLDocument,
	scripts: Readonly<Record<string, ScriptSource>>,
	query: string,
) => {
	if (definition.page.kind !== "plugin-route") {
		return Object.hasOwn(document.queries, query)
			? { query, document, script: null, manifestQuery: null }
			: null;
	}
	const script = Object.hasOwn(scripts, query) ? scripts[query] : undefined;
	if (script !== undefined) {
		return { query, script, document, manifestQuery: query };
	}
	const selected = manifestQueryDocument(document, query);
	const [first] = Object.keys(selected?.queries ?? {});
	return selected && first !== undefined
		? { query: first, script: null, document: selected, manifestQuery: query }
		: null;
};

const snapshotResponse = (
	definition: PublicationDefinition,
	snapshot: PublicationSnapshot,
	query: string,
): null | RyotQLResponse => {
	if (definition.page.kind === "plugin-route") {
		const response = manifestQueryResponse(snapshot.result, query);
		return Object.keys(response.data).length === 0 ? null : response;
	}
	const result = Object.hasOwn(snapshot.result.data, query)
		? snapshot.result.data[query]
		: undefined;
	return result === undefined
		? null
		: {
				data: { [query]: result },
				...(snapshot.result.execution === undefined
					? {}
					: { execution: snapshot.result.execution }),
			};
};

type Link = NonNullable<Effect.Success<ReturnType<PublicationsRepository["Service"]["findLink"]>>>;

const assetKey = (
	principal: PublicationPrincipalValue,
	revision: number,
	locator: ManagedAssetLocator,
) =>
	`publication-assets:${principal.sessionKey}:${revision}:${sha256Hex(`${locator.type}:${locator.key}`)}`;

export class PublicationVisitsService extends Context.Service<PublicationVisitsService>()(
	"@ryot-io/kernel-backend/modules/publications/visits/PublicationVisitsService",
	{
		make: Effect.gen(function* () {
			const pages = yield* PagesService;
			const config = yield* AppConfig;
			const ryotql = yield* RyotQLService;
			const limits = yield* PublicationVisitLimits;
			const assets = yield* ManagedAssetsService;
			const sessions = yield* PublicationSessions;
			const repository = yield* PublicationsRepository;
			const runtime = yield* PublicationRuntime;
			const values = yield* TransientValues;
			const grants = yield* ClientArtifactGrantService;

			const requireEnabled = config.server.disablePublications
				? Effect.fail(unavailable("disabled"))
				: Effect.void;

			const requireVisible = Effect.fn("PublicationVisits.requireVisible")(function* (
				publicationId: PublicationId,
				link: null | Link,
			) {
				yield* requireEnabled;
				const found = yield* repository.findForVisit(publicationId);
				if (!found || (link !== null && link.publicationId !== publicationId)) {
					return yield* unavailable("not-found");
				}
				if (found.publication.revokedAt !== null || link?.revokedAt) {
					return yield* unavailable("revoked");
				}
				const now = yield* Clock.currentTimeMillis;
				if (link?.expiresAt && link.expiresAt.getTime() <= now) {
					return yield* unavailable("expired");
				}
				if (found.owner.disabledAt !== null) {
					return yield* unavailable("page-unavailable");
				}
				return found;
			});

			const exchange = Effect.fn("PublicationVisits.exchange")(function* ({
				secret,
				publicationId,
				visitorAddress,
			}: {
				readonly secret: string;
				readonly publicationId: PublicationId;
				readonly visitorAddress: null | string;
			}) {
				yield* requireEnabled;
				yield* limits.admitExchange(visitorAddress);
				const link = isOpaqueTicket(secret)
					? yield* repository.findLinkByHash(sha256Hex(secret))
					: null;
				if (link === null) {
					return yield* unavailable("not-found");
				}
				yield* requireVisible(publicationId, link);
				yield* repository.markLinkExchanged(link.id);
				return yield* sessions.start({
					publicationId,
					linkId: link.id,
					linkExpiresAt: link.expiresAt,
				});
			});

			const authenticate = Effect.fn("PublicationVisits.authenticate")(function* (token: string) {
				yield* requireEnabled;
				const session = yield* sessions.find(token);
				const link = session.linkId === null ? null : yield* repository.findLink(session.linkId);
				if (session.linkId !== null && link === null) {
					return yield* unavailable("revoked");
				}
				yield* requireVisible(session.publicationId, link);
				return {
					sessionKey: session.sessionKey,
					publicationId: session.publicationId,
				} satisfies PublicationPrincipalValue;
			});

			const resolve = Effect.fn("PublicationVisits.resolve")(function* (
				principal: PublicationPrincipalValue,
			) {
				const found = yield* requireVisible(principal.publicationId, null);
				const resolved = yield* runtime
					.resolve(
						UserId.make(found.publication.userId),
						found.publication.definition,
						found.publication.snapshot,
					)
					.pipe(
						Effect.catchTag("PublicationBadRequest", (error) => {
							const code = error.reason.code;
							return unavailable(
								code === "dependency-unavailable" ||
									code === "source-unavailable" ||
									code === "bindings-invalid" ||
									code === "snapshot-needs-refresh"
									? code
									: "page-unavailable",
							);
						}),
					);
				return { ...found, ...resolved };
			});
			const page = Effect.fn("PublicationVisits.page")(function* (
				principal: PublicationPrincipalValue,
			) {
				const found = yield* resolve(principal);
				const { prepared, publication } = found;
				const published = publication.definition.page;
				const ownerName = publication.showOwnerName ? found.owner.name : null;
				const mode = publication.definition.mode;
				let itemCount =
					typeof found.settings["itemCount"] === "number" ? found.settings["itemCount"] : undefined;
				if (mode === "live" && published.kind === "kernel") {
					const result = yield* limits.withSessionPermit(
						principal.sessionKey,
						ryotql
							.executeDeclared(
								{
									userId: publication.userId,
									plugins: found.prepared.plugins,
									language: found.owner.preferences.contentLanguage,
								},
								found.document,
								{ query: "count", arguments: publication.definition.arguments },
								"publication",
								clientPagePluginRevisions(found.prepared.capturedComposition.identity),
							)
							.pipe(
								Effect.catchTags({
									RyotQLBadRequest: () => unavailable("source-unavailable"),
									RyotQLInternalError: () => unavailable("source-unavailable"),
								}),
							),
					);
					const count = decodeSavedViewCount(result);
					if (Result.isFailure(count)) {
						return yield* unavailable("source-unavailable");
					}
					itemCount = count.success;
				}
				let renderer: PublicationVisitorPage["context"]["renderer"] = {
					kind: "kernel",
					name: "publication",
				};
				if (prepared.route) {
					renderer = {
						kind: "plugin",
						pluginId: prepared.route.pluginId,
						exportName: prepared.route.exportName,
					};
				}
				return {
					composition: prepared.composition,
					catalogs: yield* pages.publicationCatalogs(prepared.capturedComposition),
					publication: {
						mode,
						ownerName,
						icon: publication.icon,
						title: publication.title,
						publicationId: publication.id,
						revision: publication.revision,
						...(itemCount === undefined ? {} : { itemCount }),
						description: publication.description,
					},
					context: {
						renderer,
						dataSources: null,
						contributors: prepared.contributors,
						route: { params: { ...prepared.route?.params } },
						view: { icon: publication.icon, name: publication.title },
						settings: {
							...found.settings,
							...(itemCount === undefined ? {} : { itemCount }),
							mode,
							ownerName,
							description: publication.description,
						},
						target: {
							kind: "publication",
							publicationId: publication.id,
							route:
								published.kind === "plugin-route"
									? { path: published.path, scope: published.scope, packageId: published.packageId }
									: null,
						},
					},
				} satisfies PublicationVisitorPage;
			});
			const document = Effect.fn("PublicationVisits.document")(function* (
				principal: PublicationPrincipalValue,
				compositionHash: string,
			) {
				const found = yield* resolve(principal);
				const generated = yield* pages
					.publicationDocument(
						UserId.make(found.publication.userId),
						compositionHash,
						found.publication.definition.page,
						(hash) =>
							Effect.map(
								grants.issue(UserId.make(found.publication.userId), hash, {
									sessionKey: principal.sessionKey,
									revision: found.publication.revision,
									publicationId: principal.publicationId,
								}),
								({ token }) => token,
							),
						found.publication.snapshot ?? undefined,
					)
					.pipe(Effect.catchTag("ClientPagePreparationError", () => Effect.succeed(null)));
				if (!generated) {
					return yield* new PublicationDocumentStale({
						reason: { code: "publication-document-stale" },
					});
				}
				return generated;
			});

			const query = Effect.fn("PublicationVisits.query")(function* (
				principal: PublicationPrincipalValue,
				request: VisitorRequest,
			) {
				const found = yield* resolve(principal);
				const { publication } = found;
				const { query: _query, ...requestValues } = request;
				if (publication.definition.mode === "snapshot") {
					const snapshot = publication.snapshot;
					if (!snapshot) {
						return yield* unavailable("page-unavailable");
					}
					yield* visitorArguments(snapshot.arguments, [], request.arguments);
					if (
						request.filter !== undefined ||
						request.sort !== undefined ||
						(request.pages && Object.keys(request.pages).length > 0)
					) {
						return yield* invalidQuery(snapshotRequestMessage);
					}
					const response = snapshotResponse(publication.definition, snapshot, request.query);
					if (!response) {
						return yield* invalidQuery(`Query '${request.query}' has no snapshot result`);
					}
					return response;
				}
				const selected = visitorQuery(
					publication.definition,
					found.document,
					found.scripts,
					request.query,
				);
				if (!selected) {
					return yield* invalidQuery(`Query '${request.query}' is not declared`);
				}
				const owner = {
					userId: publication.userId,
					plugins: found.prepared.plugins,
					language: found.owner.preferences.contentLanguage,
				};
				const argumentValues = yield* visitorArguments(
					publication.definition.arguments,
					publication.definition.visitorParameters,
					request.arguments,
				);
				const result = yield* limits.withSessionPermit(
					principal.sessionKey,
					selected.script === null
						? ryotql.executeDeclared(
								owner,
								selected.document,
								{
									...(selected.manifestQuery === null
										? { ...requestValues, query: selected.query }
										: manifestQueryRequest(requestValues, selected.manifestQuery)),
									arguments: argumentValues,
								},
								"publication",
								clientPagePluginRevisions(found.prepared.capturedComposition.identity),
							)
						: ryotql.executeForVisitor(
								owner,
								{ ...requestValues, arguments: argumentValues },
								selected.script,
							),
				);
				for (const locator of managedAssetLocators(result)) {
					yield* values.set(
						assetKey(principal, publication.revision, locator),
						"granted",
						Duration.hours(1),
					);
				}
				return selected.manifestQuery === null || selected.script !== null
					? result
					: manifestQueryResponse(result, selected.manifestQuery);
			});
			const describe = Effect.fn("PublicationVisits.describe")(function* (
				principal: PublicationPrincipalValue,
				queryName: string,
				argumentsValue?: VisitorRequest["arguments"],
			) {
				const found = yield* resolve(principal);
				const { definition } = found.publication;
				const parameters = found.document.parameters ?? { fields: {} };
				if (definition.mode === "snapshot") {
					const snapshot = found.publication.snapshot;
					if (!snapshot || !snapshotResponse(definition, snapshot, queryName)) {
						return yield* invalidQuery(`Query '${queryName}' is not declared`);
					}
					yield* visitorArguments(snapshot.arguments, [], argumentsValue);
					return { sort: [], parameters, filter: [] };
				}
				const selected = visitorQuery(definition, found.document, found.scripts, queryName);
				if (!selected) {
					return yield* invalidQuery(`Query '${queryName}' is not declared`);
				}
				const argumentValues = yield* visitorArguments(
					definition.arguments,
					definition.visitorParameters,
					argumentsValue,
				);
				if (selected.script !== null) {
					return { sort: [], parameters, filter: [] };
				}
				return yield* limits.withSessionPermit(
					principal.sessionKey,
					ryotql.describeDeclared(
						{
							plugins: found.prepared.plugins,
							userId: found.publication.userId,
							language: found.owner.preferences.contentLanguage,
						},
						selected.document,
						selected.query,
						argumentValues,
					),
				);
			});
			const resolveAssets = Effect.fn("PublicationVisits.resolveAssets")(function* (
				principal: PublicationPrincipalValue,
				locators: readonly ManagedAssetLocator[],
			) {
				const found = yield* requireVisible(principal.publicationId, null);
				const stored = new Set(
					managedAssetLocators(found.publication.snapshot?.result).map(
						(locator) => `${locator.type}:${locator.key}`,
					),
				);
				const permitted: ManagedAssetLocator[] = [];
				for (const locator of locators) {
					const allowed =
						found.publication.definition.mode === "snapshot"
							? stored.has(`${locator.type}:${locator.key}`)
							: (yield* values.get(assetKey(principal, found.publication.revision, locator))) ===
								"granted";
					if (allowed) {
						permitted.push(locator);
					}
				}
				return yield* limits
					.withSessionPermit(
						principal.sessionKey,
						assets.resolveDownloads({ id: UserId.make(found.publication.userId) }, permitted),
					)
					.pipe(
						Effect.catchTags({
							BadRequest: () => Effect.succeed([]),
							UploadBadRequest: () => Effect.succeed([]),
						}),
					);
			});

			return { page, query, describe, document, exchange, authenticate, resolveAssets };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
