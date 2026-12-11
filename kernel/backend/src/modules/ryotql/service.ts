import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { DbError, dieOnDbError } from "@ryot-io/contract/errors";
import {
	ENTITY_PRESENTATION_FIELD,
	type EntityPresentationPayload,
} from "@ryot-io/contract/modules/entities/presentation";
import type { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import { resolveStoredPluginUserSettings } from "@ryot-io/contract/modules/plugins/user-settings";
import { documentTables, type RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLBadRequest, RyotQLInternalError } from "@ryot-io/contract/modules/ryotql/contract";
import type {
	PresentationSelection,
	QueryExecution,
	RowsResult,
	RyotQLResult,
} from "@ryot-io/contract/modules/ryotql/language";
import { argumentIssuesMessage, bindArguments } from "@ryot-io/contract/modules/ryotql/parameters";
import {
	type DescribeResponse,
	executionEntitlements,
	type ExecutionRequest,
	type ExecutionSource,
} from "@ryot-io/contract/modules/ryotql/request";
import {
	type AccessClass,
	type AuthorizationContext,
	isFirstPartyCredential,
} from "@ryot-io/contract/oauth";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import {
	defaultUserPreferences,
	resolveWeekStart,
} from "@ryot-io/contract/schema/user-preferences";
import { collectionSubjectsDocument } from "@ryot-io/ryotql-recipes/collections";
import {
	compileControlFilter,
	compileControlSort,
	type ControlSchema,
	describeFilterFields,
	hasMembershipControls,
	resolveControl,
} from "@ryot-io/ryotql-recipes/controls";
import {
	presentationDocument,
	PresentationIdentities,
	presentationIdentities,
	PresentationRows,
} from "@ryot-io/ryotql-recipes/presentations";
import { storedValidationBranches } from "@ryot-io/ryotql-recipes/stored-validation";
import {
	bindDocument as bindAuthoredDocument,
	cursorBindingKey,
	validateAuthoredDocument,
	type ValidatedRyotQLDocument,
} from "@ryot-io/ryotql/binding";
import type { RyotQLAudience } from "@ryot-io/ryotql/catalog";
import { PAGE_BUDGET_BYTES, type PageAudience, queryPaging } from "@ryot-io/ryotql/paging";
import {
	type ExpandedNamedQuery,
	type ExpandedRyotQLDocument,
	validateRyotQLDocument,
} from "@ryot-io/ryotql/validator";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core";
import type { EffectPgDatabase } from "drizzle-orm/effect-postgres";
import { Context, DateTime, Deferred, Effect, Layer, Match, Result, Schema } from "effect";

import { DefinitionCatalog, pluginOwner } from "#modules/definitions/catalog";
import { type DefinitionReadContext, isOwnDraftRevision } from "#modules/definitions/read-context";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { user as userTable } from "#schema/tables/auth";
import { plugin, pluginInstallation } from "#schema/tables/core";

import { bindRyotQLDocument, type PluginBinding, pluginIdentityReferences } from "./binding";
import type { RyotQLAuthorityScope, RyotQLExecutionScope } from "./catalog";
import { compileSubjectSet, executeNamedQuery } from "./executor";
import {
	cutPage,
	fixedEntriesBytes,
	presentLeadingRows,
	responseOverheadBytes,
	splitBudget,
} from "./page-cut";
import { RyotQLSources } from "./sources";

const RYOTQL_STATEMENT_TIMEOUT_MS = 30_000;
const collectionSubjects = Result.getOrThrow(
	validateAuthoredDocument(collectionSubjectsDocument.document),
);
const PUBLICATION_STATEMENT_TIMEOUT_MS = 10_000;

export const invalidQuery = (message: string) =>
	new RyotQLBadRequest({ reason: { message, code: "invalid-query" } });
const demoScopeFailure = () =>
	invalidQuery("The query reads fields that are not readable in this scope");
const sourceScope = (
	scope: RyotQLAuthorityScope,
	definitionContext: undefined | DefinitionReadContext,
): RyotQLAuthorityScope =>
	definitionContext === undefined || scope.type !== "user"
		? scope
		: { ...scope, definitionContext };

/** The owner a declared document runs as, reading only rows of the given plugins and the kernel. */
type DeclaredOwner = {
	readonly userId: string;
	readonly language: null | string;
	readonly plugins: ReadonlyArray<string>;
};

class DiscardedSavepoint extends Schema.TaggedError<
	DiscardedSavepoint,
	{ readonly brand: unique symbol }
>()("DiscardedSavepoint", {}) {}

export class RyotQLService extends Context.Service<RyotQLService>()(
	"@ryot-io/kernel-backend/modules/ryotql/service/RyotQLService",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const signer = yield* HmacSigner;
			const catalogs = yield* DefinitionCatalog;
			const sources = yield* RyotQLSources;
			const entitlements = yield* EntitlementService;
			const authorizeRequest = Effect.fnUntraced(function* (
				userId: string,
				request: Pick<ExecutionRequest, "source" | "filter" | "arguments">,
				authorization: AuthorizationContext,
			) {
				const { source } = request;
				const inner = source.kind === "plugin-draft" ? source.source : source;
				if (inner.kind === "inline" && !isFirstPartyCredential(authorization.credential)) {
					yield* entitlements.require("pro");
				}
				let declared = null;
				if (source.kind === "plugin") {
					declared = yield* catalogs.declaredQuery(userId, source, source.query).pipe(dieOnDbError);
				} else if (source.kind === "plugin-draft") {
					declared = (yield* sources.draftQuery(userId, source).pipe(dieOnDbError))?.declared;
				}
				const parameters =
					inner.kind === "inline" ? inner.document.parameters : declared?.document.parameters;
				for (const required of executionEntitlements(parameters, request, declared?.entitlement)) {
					yield* entitlements.require(required);
				}
			});

			// Only rolling back a savepoint reverts READ ONLY and local settings; releasing it would leave
			// them on the transaction of the write that is reading its own changes.
			const discardedSavepoint = <A, E, R>(read: Effect.Effect<A, E, R>) =>
				Effect.gen(function* () {
					const finished = yield* Deferred.make<A>();
					return yield* session
						.savepoint(
							read.pipe(
								Effect.flatMap((value) => Deferred.succeed(finished, value)),
								Effect.andThen(new DiscardedSavepoint()),
							),
						)
						.pipe(Effect.catchTag("DiscardedSavepoint", () => Deferred.await(finished)));
				});

			const runRead = Effect.fnUntraced(function* <A, E, R>(
				timeoutMs: number,
				body: (transaction: EffectPgDatabase) => Effect.Effect<A, E, R>,
			) {
				const joined = yield* session.isTransactionActive;
				const read = session.run((transaction) =>
					Effect.gen(function* () {
						yield* transaction.execute(
							joined
								? sql`SET TRANSACTION READ ONLY`
								: sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`,
						);
						yield* transaction.execute(
							sql`SELECT set_config('statement_timeout', ${timeoutMs.toString()}, true), set_config('plan_cache_mode', 'force_custom_plan', true)`,
						);
						return yield* body(transaction);
					}),
				);
				return yield* (joined ? discardedSavepoint(read) : session.transaction(read)).pipe(
					Effect.catchIf(
						(error): error is DbError => error instanceof DbError,
						(error) =>
							Effect.logError("RyotQL database execution failed", error).pipe(
								Effect.andThen(
									Match.value(error.code).pipe(
										Match.when("57014", () =>
											Effect.fail(
												new RyotQLBadRequest({
													reason: { limitMs: timeoutMs, code: "query-timeout" },
												}),
											),
										),
										Match.orElse(() =>
											Effect.fail(
												new RyotQLInternalError({ reason: { code: "execution-failed" } }),
											),
										),
									),
								),
							),
					),
				);
			});

			const readyUserPlugins = (userId: string) =>
				Effect.map(catalogs.userPlugins(userId), (plugins) =>
					plugins.filter(({ health }) => health === "ready"),
				);

			const draftOwner = Effect.fn("RyotQLService.draftOwner")(function* (
				context: DefinitionReadContext,
				userId: string,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select({ pluginId: plugin.id, packageId: plugin.packageId })
						.from(plugin)
						.where(and(eq(plugin.id, context.pluginId), isOwnDraftRevision(context, userId)))
						.limit(1),
				);
				return row && { ...row, scope: "user" as const };
			});
			const scopePlugins = Effect.fnUntraced(function* (
				transaction: EffectPgDatabase,
				scope: RyotQLAuthorityScope,
			) {
				if (scope.type === "user") {
					const visible = scope.plugins;
					const plugins = (yield* readyUserPlugins(scope.userId)).filter(
						({ pluginId }) => visible === undefined || visible.includes(pluginId),
					);
					const context = scope.definitionContext;
					if (!context?.draft || plugins.some(({ pluginId }) => pluginId === context.pluginId)) {
						return plugins;
					}
					const owner = yield* draftOwner(context, scope.userId);
					return owner ? [...plugins, owner] : plugins;
				}
				const plugins = yield* transaction
					.select({ pluginId: plugin.id, ownerId: plugin.ownerId, packageId: plugin.packageId })
					.from(plugin)
					.where(
						and(
							eq(plugin.status, "active"),
							scope.type === "plugin" ? isNull(plugin.ownerId) : undefined,
						),
					);
				const available = Array.from(plugins, (entry) => ({
					...entry,
					scope: entry.ownerId === null ? ("system" as const) : ("user" as const),
				}));
				if (
					scope.type === "plugin" &&
					!available.some(({ pluginId }) => pluginId === scope.pluginId)
				) {
					available.push({
						ownerId: null,
						scope: "system",
						pluginId: scope.pluginId,
						packageId: scope.packageId,
					});
				}
				return available;
			});

			const bindDocument = Effect.fnUntraced(function* <E, R>(
				document: ExpandedRyotQLDocument,
				scope: RyotQLAuthorityScope,
				loadCatalog: Effect.Effect<ReadonlyArray<PluginBinding>, E, R>,
			) {
				const catalog = pluginIdentityReferences(document).length === 0 ? [] : yield* loadCatalog;
				return yield* bindRyotQLDocument(document, scope, catalog);
			});

			const runDocument = Effect.fnUntraced(function* <E, R>(
				transaction: EffectPgDatabase,
				scope: RyotQLExecutionScope,
				document: ExpandedRyotQLDocument,
				options: {
					readonly audience: PageAudience;
					readonly execution: QueryExecution;
					readonly loadCatalog: Effect.Effect<ReadonlyArray<PluginBinding>, E, R>;
				},
			) {
				const bound = yield* bindDocument(document, scope, options.loadCatalog);
				const validated = validateRyotQLDocument(bound, scope);
				if (validated.error !== null) {
					return yield* invalidQuery(validated.error);
				}
				const projection = Effect.fnUntraced(function* (source: RyotQLDocument) {
					const expanded = yield* Effect.fromResult(
						Result.flatMap(validateAuthoredDocument(source), (authored) =>
							bindAuthoredDocument(
								authored,
								{},
								{
									reportingTimeZone: options.execution.timeZone,
									now: DateTime.toDateUtc(DateTime.makeUnsafe(options.execution.now)),
								},
							),
						),
					).pipe(Effect.mapError((error) => invalidQuery(error.message)));
					const preliminary = validateRyotQLDocument(expanded.document, scope);
					if (preliminary.error !== null) {
						return yield* invalidQuery(preliminary.error);
					}
					const projectionDocument = yield* bindDocument(
						preliminary.value,
						scope,
						options.loadCatalog,
					);
					const checked = validateRyotQLDocument(projectionDocument, scope);
					if (checked.error !== null) {
						return yield* invalidQuery(checked.error);
					}
					const query = projectionDocument.queries["items"];
					if (!query) {
						return yield* invalidQuery("Missing presentation query");
					}
					return (yield* executeNamedQuery(scope, query, "items", transaction).pipe(
						Effect.provideService(HmacSigner, signer),
					)).result;
				});
				const present = Effect.fnUntraced(function* (
					result: RyotQLResult,
					selection: undefined | PresentationSelection,
					shareBytes: number | undefined,
				) {
					if (!selection || result.type !== "rows") {
						return result;
					}
					if (scope.type !== "user") {
						return yield* invalidQuery("Entity presentations require a user scope");
					}
					const catalog = yield* catalogs.forUser(scope.userId);
					const presentChunk = Effect.fnUntraced(function* (chunk: RowsResult["items"]) {
						const ids = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(
							chunk.map((row) => row[selection.entityId]),
						).pipe(
							Effect.mapError(() =>
								invalidQuery("Presentation selection must name an entity ID field"),
							),
						);
						const payloads = new Map<string, EntityPresentationPayload>();
						const identities = yield* Schema.decodeUnknownEffect(PresentationIdentities)(
							yield* projection(presentationIdentities(ids)),
						).pipe(Effect.mapError(() => invalidQuery("Invalid presentation identities")));
						for (const installedPlugin of catalog.plugins.filter(
							(candidate) => candidate.health === "ready" && candidate.isDefinitionEffective,
						)) {
							if (!identities.items.some((row) => row.pluginId === installedPlugin.pluginId)) {
								continue;
							}
							if (
								scope.presentationRevisions &&
								!Object.hasOwn(scope.presentationRevisions, installedPlugin.pluginId)
							) {
								continue;
							}
							const revisionId =
								scope.presentationRevisions?.[installedPlugin.pluginId] ??
								(scope.definitionContext?.pluginId === installedPlugin.pluginId
									? scope.definitionContext.pluginRevisionId
									: installedPlugin.activeRevisionId);
							const revision = yield* catalogs.revision(revisionId);

							for (const [schemaSlug, registration] of Object.entries(
								revision.sections.client?.entities ?? {},
							)) {
								const selected = identities.items.filter(
									(row) =>
										row.pluginId === installedPlugin.pluginId && row.schemaSlug === schemaSlug,
								);
								if (selected.length === 0) {
									continue;
								}
								const declaration = registration.presentation;
								if (!declaration) {
									if (registration.gridPresentation || registration.listPresentation) {
										return yield* invalidQuery(
											`Missing presentation declaration for '${schemaSlug}'`,
										);
									}
									continue;
								}
								const rows = yield* Schema.decodeUnknownEffect(PresentationRows)(
									yield* projection(
										presentationDocument({
											schemaSlug,
											pluginId: installedPlugin.pluginId,
											ids: selected.map((row) => row.id),
											fields: declaration[selection.scope],
											include: selection.scope === "owner" ? declaration.ownerIncludes : undefined,
										}),
									),
								).pipe(
									Effect.mapError(() =>
										invalidQuery(`Invalid presentation result for '${schemaSlug}'`),
									),
								);
								const [installation] =
									selection.scope === "owner" && declaration.settings
										? yield* transaction
												.select({ settings: pluginInstallation.userSettings })
												.from(pluginInstallation)
												.where(
													and(
														eq(pluginInstallation.id, installedPlugin.installationId),
														eq(pluginInstallation.userId, scope.userId),
													),
												)
										: [];
								const settings =
									selection.scope === "owner" &&
									declaration.settings &&
									revision.sections.userSettingsSchema
										? yield* resolveStoredPluginUserSettings(
												revision.sections.userSettingsSchema,
												installation?.settings ?? {},
											).pipe(Effect.mapError(() => invalidQuery("Invalid presentation settings")))
										: null;
								for (const row of rows.items) {
									const { __presentationEntityId: id, ...data } = row;
									if (typeof id !== "string") {
										return yield* invalidQuery("Presentation result has no entity ID");
									}
									payloads.set(id, {
										data,
										schemaSlug,
										scope: selection.scope,
										pluginId: installedPlugin.pluginId,
										context: { ...options.execution, settings },
									});
								}
							}
						}
						return chunk.map((row, index) => ({
							...row,
							[ENTITY_PRESENTATION_FIELD]: payloads.get(ids[index] ?? "") ?? null,
						}));
					});
					return {
						...result,
						items: yield* presentLeadingRows(result.items, shareBytes, presentChunk),
					};
				});
				const run = (name: string, query: ExpandedNamedQuery, prefilterBytes?: number) =>
					executeNamedQuery(
						{ ...scope, cursorIdentity: `${scope.cursorIdentity ?? ""}:${name}` },
						query,
						name,
						transaction,
						prefilterBytes,
					).pipe(
						Effect.provideService(HmacSigner, signer),
						Effect.flatMap((uncut) =>
							present(
								uncut.result,
								query.output.type === "rows" ? query.output.presentation : undefined,
								prefilterBytes,
							).pipe(Effect.map((result) => ({ ...uncut, result }))),
						),
					);
				const queries = Object.entries(bound.queries);
				const budget = PAGE_BUDGET_BYTES[options.audience];
				const overhead = responseOverheadBytes(options.execution);
				const fixed = new Map<string, RyotQLResult>();
				for (const [name, query] of queries) {
					if (queryPaging(query) === null) {
						fixed.set(name, (yield* run(name, query)).result);
					}
				}
				const share =
					budget === undefined
						? undefined
						: splitBudget(
								budget,
								overhead,
								yield* fixedEntriesBytes([...fixed], budget - overhead),
								queries.length - fixed.size,
							);
				const data: (readonly [string, RyotQLResult])[] = [];
				for (const [name, query] of queries) {
					data.push([
						name,
						fixed.get(name) ??
							(yield* cutPage(name, yield* run(name, query, share), share).pipe(
								Effect.provideService(HmacSigner, signer),
							)),
					]);
				}
				return { data: Object.fromEntries(data) };
			});

			const controlSchemas = Effect.fn("RyotQLService.controlSchemas")(function* (
				scope: RyotQLAuthorityScope,
			): Effect.fn.Return<readonly ControlSchema[], DbError> {
				if (scope.type === "user") {
					const catalog = yield* catalogs.forUser(scope.userId);
					const context = scope.definitionContext;
					const owner = context?.draft
						? yield* draftOwner(context, scope.userId)
						: catalog.plugins.find(
								(entry) => entry.pluginId === context?.pluginId && entry.isDefinitionEffective,
							);
					if (context === undefined || owner === undefined) {
						return catalog.entitySchemas;
					}
					const pinned = yield* catalogs.revision(context.pluginRevisionId);
					return [
						...catalog.entitySchemas.filter((entry) => entry.pluginId !== context.pluginId),
						...pinned.entitySchemas.map((entry) =>
							Object.assign({}, entry, pluginOwner(owner), { isEffective: true }),
						),
					];
				}
				if (scope.type === "plugin") {
					return (yield* catalogs.revision(scope.pluginRevisionId)).entitySchemas.map((entry) =>
						Object.assign({}, entry, {
							isEffective: true,
							pluginId: scope.pluginId,
							packageId: scope.packageId,
							pluginScope: "system" as const,
						}),
					);
				}
				return [];
			});

			const prepareRequest = Effect.fn("RyotQLService.prepareRequest")(function* (
				transaction: EffectPgDatabase,
				requestScope: RyotQLAuthorityScope,
				request: ExecutionRequest,
				{
					path = [],
					executionNow,
					forbiddenSource,
					authored: validatedSelection,
					budget = { sources: 0, revisions: {}, identities: [] },
				}: {
					readonly executionNow?: Date;
					readonly path?: readonly string[];
					readonly authored?: ValidatedRyotQLDocument;
					readonly forbiddenSource?: undefined | SavedViewReference;
					readonly budget?: {
						sources: number;
						identities: string[];
						revisions: Record<string, number>;
					};
				} = {},
			): Effect.fn.Return<
				{
					readonly execution: QueryExecution;
					readonly scope: RyotQLExecutionScope;
					readonly document: ExpandedRyotQLDocument;
				},
				DbError | RyotQLBadRequest | DemoOperationProtected | EffectDrizzleQueryError
			> {
				const resolved = yield* sources.resolve(requestScope, request.source);
				const scope = sourceScope(requestScope, resolved.definitionContext);
				budget.identities.push(resolved.identity);
				if (path.includes(resolved.identity)) {
					return yield* invalidQuery("Query sources must not reference themselves");
				}
				if (path.length >= 16) {
					return yield* invalidQuery("Query sources may nest at most 16 levels deep");
				}
				if (++budget.sources > 64) {
					return yield* invalidQuery("A query may use at most 64 sources");
				}
				const values = {
					...resolved.values,
					...request,
					arguments: { ...resolved.values.arguments, ...request.arguments },
				};
				const argumentsResult = bindArguments(resolved.document.parameters, values.arguments);
				if (Result.isFailure(argumentsResult)) {
					return yield* invalidQuery(argumentIssuesMessage(argumentsResult.failure));
				}
				const selected =
					resolved.selectedQuery === undefined
						? resolved.document
						: {
								...resolved.document,
								queries: Object.fromEntries(
									Object.entries(resolved.document.queries).filter(
										([name]) => name === resolved.selectedQuery,
									),
								),
							};
				const authored =
					validatedSelection ??
					(yield* Effect.fromResult(validateAuthoredDocument(selected)).pipe(
						Effect.mapError((error) => invalidQuery(error.message)),
					));
				const now = executionNow ?? DateTime.toDateUtc(yield* DateTime.now);
				let ownerId: string | undefined;
				if (scope.type === "user") {
					ownerId = scope.userId;
				}
				const [owner] =
					ownerId === undefined
						? []
						: yield* transaction
								.select({ preferences: userTable.preferences })
								.from(userTable)
								.where(eq(userTable.id, ownerId))
								.limit(1);
				const weekStart = resolveWeekStart(owner?.preferences ?? defaultUserPreferences);
				const schemas = yield* controlSchemas(scope);
				const sourceSelections: Record<string, SQL> = {};
				const references = new Set<string>();
				const visit = (value: unknown): void => {
					if (isUnknownArray(value)) {
						for (const child of value) {
							visit(child);
						}
						return;
					}
					if (!isObjectRecord(value) || value["type"] === "literal") {
						return;
					}
					if (value["type"] === "sourceEntity" && typeof value["parameter"] === "string") {
						const reference = argumentsResult.success[value["parameter"]];
						if (typeof reference === "string") {
							references.add(reference);
						}
					}
					for (const child of Object.values(value)) {
						visit(child);
					}
				};
				visit(selected.queries);
				if ([...documentTables(selected)].some((table) => table.startsWith("sourceEntity:"))) {
					return yield* invalidQuery(
						"Source entity tables are read through source parameters only",
					);
				}
				for (const reference of references) {
					if (++budget.sources > 64) {
						return yield* invalidQuery("A query may use at most 64 sources");
					}
					if (scope.type !== "user") {
						return yield* invalidQuery("Source parameters require a user scope");
					}
					const source = yield* sources
						.entitySource(scope, reference)
						.pipe(
							Effect.catchTag("RyotQLBadRequest", () =>
								invalidQuery(`Source '${reference}' is unavailable`),
							),
						);
					if (
						source.kind === "savedView" &&
						forbiddenSource !== undefined &&
						jsonValueEquals(source.reference, forbiddenSource)
					) {
						return yield* invalidQuery("A saved view cannot use itself as a source");
					}
					let selection: ExpandedRyotQLDocument;
					let subjectAlias: string;
					let selectionScope = { ...scope, weekStart };
					if (source.kind === "collection") {
						budget.identities.push(stableStringify({ collectionId: source.id }));
						budget.revisions[`sourceEntity:${reference}`] = source.revision;
						subjectAlias = collectionSubjectsDocument.subjectAlias;
						const collection = yield* Effect.fromResult(
							bindAuthoredDocument(
								collectionSubjects,
								{ arguments: { collectionId: source.id } },
								{ now, reportingTimeZone: owner?.preferences.reportingTimeZone ?? "UTC" },
							),
						).pipe(Effect.orDie);
						const validated = validateRyotQLDocument(collection.document, scope);
						if (validated.error !== null) {
							return yield* invalidQuery(validated.error);
						}
						selection = validated.value;
					} else {
						subjectAlias = source.subjectAlias;
						const prepared = yield* prepareRequest(
							transaction,
							scope,
							{ source: { kind: "savedView", query: source.query, reference: source.reference } },
							{ budget, forbiddenSource, executionNow: now, path: [...path, resolved.identity] },
						);
						selection = prepared.document;
						if (prepared.scope.type !== "user") {
							return yield* invalidQuery("Source saved views must run in a user scope");
						}
						selectionScope = prepared.scope;
					}
					const bound = yield* bindDocument(
						selection,
						selectionScope,
						scopePlugins(transaction, selectionScope),
					);
					const [query] = Object.values(bound.queries);
					if (
						query?.output.type !== "rows" ||
						![
							query.from,
							...(query.joins ?? []).flatMap((join) =>
								join.type === "jsonElements" ? [] : [join.table],
							),
						].some((table) => table.alias === subjectAlias && table.table === "entity")
					) {
						return yield* invalidQuery(`Source '${reference}' must return entity rows`);
					}
					sourceSelections[`sourceEntity:${reference}`] = compileSubjectSet(
						selectionScope,
						{ ...query, output: query.output },
						subjectAlias,
					);
				}
				const memberships = hasMembershipControls(resolved.document)
					? yield* sources.membershipSources(scope, resolved.document, argumentsResult.success)
					: [];
				const bound = bindAuthoredDocument(authored, values, {
					now,
					reportingTimeZone: owner?.preferences.reportingTimeZone ?? "UTC",
					resolveSourceEntity: (reference, alias) =>
						sourceSelections[`sourceEntity:${reference}`] === undefined
							? Result.fail(new Error("Unresolved source"))
							: Result.succeed({ alias, table: `sourceEntity:${reference}` }),
					sort: (name, target, value) => {
						const query = resolved.document.queries[name];
						return query === undefined
							? Result.fail(new Error("Unknown query"))
							: Result.flatMap(
									resolveControl(target, query, schemas, resolved.document, {
										memberships,
										arguments: argumentsResult.success,
									}),
									(controls) => {
										budget.identities.push(stableStringify(controls));
										return compileControlSort(controls, value);
									},
								);
					},
					filter: (name, target, value) => {
						const query = resolved.document.queries[name];
						return query === undefined
							? Result.fail(new Error("Unknown query"))
							: Result.flatMap(
									resolveControl(target, query, schemas, resolved.document, {
										memberships,
										arguments: argumentsResult.success,
									}),
									(controls) => {
										budget.identities.push(stableStringify(controls));
										return compileControlFilter(controls, query, value, now);
									},
								);
					},
				});
				if (Result.isFailure(bound)) {
					return yield* invalidQuery(bound.failure.message);
				}
				const executionScope = {
					...scope,
					weekStart,
					sourceSelections,
					sourceRevisions: { ...budget.revisions },
					cursorIdentity: cursorBindingKey({
						sort: values.sort,
						filter: values.filter,
						arguments: bound.success.arguments,
						ownerIdentity: stableStringify(scope),
						sourceIdentity: stableStringify({
							source: resolved.identity,
							dependencies: budget.identities,
						}),
					}),
				};
				const validated = validateRyotQLDocument(bound.success.document, executionScope);
				if (validated.error !== null) {
					if (
						scope.type === "user" &&
						scope.accessClass === "demo" &&
						validateRyotQLDocument(bound.success.document, {
							...scope,
							type: "user",
							accessClass: "standard",
						}).error === null
					) {
						return yield* new DemoOperationProtected({
							reason: { code: "demo-operation-protected" },
						});
					}
					return yield* invalidQuery(validated.error);
				}
				return {
					scope: executionScope,
					document: validated.value,
					execution: {
						now: now.getTime(),
						weekStart: executionScope.weekStart,
						timeZone: owner?.preferences.reportingTimeZone ?? UTC,
					},
				};
			});

			const executeWithScope = Effect.fn("RyotQLService.executeWithScope")(function* (
				scope: RyotQLAuthorityScope,
				request: ExecutionRequest,
				audience: PageAudience,
			) {
				let authored: undefined | ValidatedRyotQLDocument;
				if (request.source.kind === "inline" && request.source.document.controls === undefined) {
					const unresolvedSources = new Set<string>();
					const { query, document } = request.source;
					const selected =
						query === undefined
							? document
							: {
									...document,
									queries: Object.fromEntries(
										Object.entries(document.queries).filter(([name]) => name === query),
									),
								};
					const validated = validateAuthoredDocument(selected);
					if (Result.isFailure(validated)) {
						return yield* invalidQuery(validated.failure.message);
					}
					authored = validated.success;
					const bound = bindAuthoredDocument(validated.success, request, {
						reportingTimeZone: "UTC",
						now: DateTime.toDateUtc(yield* DateTime.now),
						resolveSourceEntity: (reference) => {
							unresolvedSources.add(reference);
							return Result.fail(new Error("Source resolution requires a transaction"));
						},
					});
					if (unresolvedSources.size === 0) {
						if (Result.isFailure(bound)) {
							return yield* invalidQuery(bound.failure.message);
						}
						const checked = validateRyotQLDocument(bound.success.document, scope);
						if (checked.error !== null) {
							if (
								scope.type === "user" &&
								scope.accessClass === "demo" &&
								validateRyotQLDocument(bound.success.document, {
									...scope,
									accessClass: "standard",
								}).error === null
							) {
								return yield* new DemoOperationProtected({
									reason: { code: "demo-operation-protected" },
								});
							}
							return yield* invalidQuery(checked.error);
						}
					}
				}

				return yield* runRead(RYOTQL_STATEMENT_TIMEOUT_MS, (transaction) =>
					Effect.gen(function* () {
						const prepared = yield* prepareRequest(
							transaction,
							scope,
							request,
							authored === undefined ? {} : { authored },
						);
						const result = yield* runDocument(transaction, prepared.scope, prepared.document, {
							audience,
							execution: prepared.execution,
							loadCatalog: scopePlugins(transaction, prepared.scope),
						});
						return { ...result, execution: prepared.execution };
					}),
				);
			});

			const describeSource = Effect.fn("RyotQLService.describeSource")(function* (
				requestScope: RyotQLAuthorityScope,
				source: ExecutionSource,
				argumentsValue?: ExecutionRequest["arguments"],
			) {
				const resolved = yield* sources.resolve(requestScope, source);
				const scope = sourceScope(requestScope, resolved.definitionContext);
				const { document, selectedQuery } = resolved;
				let context: undefined | Parameters<typeof resolveControl>[4];
				if (hasMembershipControls(document)) {
					const bound = yield* Effect.fromResult(
						bindArguments(document.parameters, { ...resolved.values.arguments, ...argumentsValue }),
					).pipe(Effect.mapError((issues) => invalidQuery(argumentIssuesMessage(issues))));
					context = {
						arguments: bound,
						memberships: yield* sources.membershipSources(scope, document, bound),
					};
				}
				const schemas = yield* controlSchemas(scope);
				yield* Effect.fromResult(storedValidationBranches(document, schemas, scope)).pipe(
					Effect.mapError((error) => invalidQuery(error.message)),
				);
				const query =
					selectedQuery === undefined
						? Object.values(document.queries)[0]
						: document.queries[selectedQuery];
				if (!query) {
					return yield* invalidQuery("The selected query is not declared");
				}
				const filters = yield* Effect.fromResult(
					resolveControl(document.controls?.filter, query, schemas, document, context),
				).pipe(Effect.mapError((error) => invalidQuery(error.message)));
				const sorts = yield* Effect.fromResult(
					resolveControl(document.controls?.sort, query, schemas, document, context),
				).pipe(Effect.mapError((error) => invalidQuery(error.message)));
				return {
					parameters: document.parameters ?? { fields: {} },
					sort: sorts.sorts.map(({ branches: _, ...choice }) => choice),
					filter: yield* Effect.fromResult(describeFilterFields(filters)).pipe(
						Effect.mapError((error) => invalidQuery(error.message)),
					),
				} satisfies typeof DescribeResponse.Type;
			});

			const describeWithScope = (
				scope: RyotQLAuthorityScope,
				source: ExecutionSource,
				argumentsValue?: ExecutionRequest["arguments"],
			) =>
				runRead(RYOTQL_STATEMENT_TIMEOUT_MS, () => describeSource(scope, source, argumentsValue));

			const executeDeclared = Effect.fn("RyotQLService.executeDeclared")(function* (
				owner: DeclaredOwner,
				document: RyotQLDocument,
				request: { readonly query?: string } & Omit<ExecutionRequest, "source">,
				audience: PageAudience,
				presentationRevisions?: Readonly<Record<string, string>>,
			) {
				const scope = {
					presentationRevisions,
					...owner,
					type: "user",
					audience: "plugin",
					accessClass: "standard",
				} as const;
				if (request.query !== undefined && !Object.hasOwn(document.queries, request.query)) {
					return yield* invalidQuery(`Query '${request.query}' is not declared`);
				}
				return yield* runRead(PUBLICATION_STATEMENT_TIMEOUT_MS, (transaction) =>
					Effect.gen(function* () {
						const now = DateTime.toDateUtc(yield* DateTime.now);
						const prepared = yield* prepareRequest(
							transaction,
							scope,
							{
								...request,
								source: {
									document,
									kind: "inline",
									...(request.query === undefined ? {} : { query: request.query }),
								},
							},
							{ executionNow: now },
						);
						const result = yield* runDocument(transaction, prepared.scope, prepared.document, {
							audience,
							execution: prepared.execution,
							loadCatalog: scopePlugins(transaction, scope),
						});
						return { ...result, execution: prepared.execution };
					}),
				).pipe(Effect.catchTag("DemoOperationProtected", demoScopeFailure));
			});
			const describeDeclared = Effect.fn("RyotQLService.describeDeclared")(function* (
				owner: DeclaredOwner,
				document: RyotQLDocument,
				query: string,
				argumentsValue?: ExecutionRequest["arguments"],
			) {
				const scope = {
					...owner,
					type: "user",
					audience: "plugin",
					accessClass: "standard",
				} as const;
				return yield* runRead(PUBLICATION_STATEMENT_TIMEOUT_MS, () =>
					Effect.gen(function* () {
						for (const [name, property] of Object.entries(document.parameters?.fields ?? {})) {
							if (property.type !== "string" || property.reference?.kind !== "entity-source") {
								continue;
							}
							const reference = argumentsValue?.[name] ?? property.defaultValue;
							if (typeof reference === "string") {
								yield* sources.entitySource(scope, reference);
							}
						}
						return yield* describeSource(
							scope,
							{ query, document, kind: "inline" },
							argumentsValue,
						);
					}),
				);
			});

			const executeForUser = (
				userId: string,
				language: null | string,
				audience: RyotQLAudience,
				request: ExecutionRequest,
				pageAudience: PageAudience,
				accessClass: AccessClass = "standard",
				definitionContext?: DefinitionReadContext,
			) => {
				const scope = {
					userId,
					language,
					audience,
					accessClass,
					type: "user",
					definitionContext,
				} as const;
				return executeWithScope(scope, request, pageAudience);
			};

			const executeForPlugin = (
				scope: Omit<Extract<RyotQLAuthorityScope, { type: "plugin" }>, "type">,
				request: ExecutionRequest,
				pageAudience: PageAudience,
			) =>
				executeWithScope({ ...scope, type: "plugin" }, request, pageAudience).pipe(
					Effect.catchTag("DemoOperationProtected", demoScopeFailure),
				);

			const executeForAdmin = (request: ExecutionRequest) =>
				executeWithScope({ type: "admin" }, request, "screen").pipe(
					Effect.catchTag("DemoOperationProtected", demoScopeFailure),
				);

			const executeAuthorized = (
				user: CurrentUserValue,
				audience: RyotQLAudience,
				request: ExecutionRequest,
				authorization: AuthorizationContext,
			) =>
				authorizeRequest(user.id, request, authorization).pipe(
					Effect.andThen(
						executeForUser(
							user.id,
							user.preferences.contentLanguage,
							audience,
							request,
							"screen",
							authorization.accessClass,
						),
					),
				);

			return {
				executeForUser,
				executeForAdmin,
				executeDeclared,
				executeForPlugin,
				describeDeclared,
				describeForAdmin: (
					source: ExecutionSource,
					argumentsValue?: ExecutionRequest["arguments"],
				) => describeWithScope({ type: "admin" }, source, argumentsValue),
				execute: (
					user: CurrentUserValue,
					request: ExecutionRequest,
					authorization: AuthorizationContext,
				) => executeAuthorized(user, "kernel", request, authorization),
				executeForPluginAudience: (
					user: CurrentUserValue,
					request: ExecutionRequest,
					authorization: AuthorizationContext,
				) => executeAuthorized(user, "plugin", request, authorization),
				validateSelectionForUser: (
					userId: string,
					request: ExecutionRequest,
					forbiddenSource?: SavedViewReference,
				) =>
					runRead(RYOTQL_STATEMENT_TIMEOUT_MS, (transaction) =>
						prepareRequest(
							transaction,
							{ userId, type: "user", language: null, audience: "plugin", accessClass: "standard" },
							request,
							{ forbiddenSource },
						),
					).pipe(Effect.asVoid),
				describe: (
					user: CurrentUserValue,
					source: ExecutionSource,
					audience: RyotQLAudience,
					authorization: AuthorizationContext,
					argumentsValue?: ExecutionRequest["arguments"],
				) =>
					authorizeRequest(user.id, { source, arguments: argumentsValue }, authorization).pipe(
						Effect.andThen(
							describeWithScope(
								{
									audience,
									type: "user",
									userId: user.id,
									accessClass: authorization.accessClass,
									language: user.preferences.contentLanguage,
								},
								source,
								argumentsValue,
							),
						),
					),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(HmacSigner.layer),
		Layer.provide(RyotQLSources.layer),
		Layer.provide(DefinitionCatalog.layer),
		Layer.provide(EntitlementService.layer),
	);
}
