import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { dieOnDbError } from "@ryot-io/contract/errors";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { operationJsonSchemaSchema } from "@ryot-io/contract/modules/plugins/query-rows";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLBadRequest, RyotQLInternalError } from "@ryot-io/contract/modules/ryotql/contract";
import type { QueryExecution, RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import { argumentIssuesMessage, bindArguments } from "@ryot-io/contract/modules/ryotql/parameters";
import {
	executionEntitlements,
	type ExecutionRequest,
	type ExecutionSource,
} from "@ryot-io/contract/modules/ryotql/request";
import {
	type AccessClass,
	type AuthorizationContext,
	isFirstPartyCredential,
} from "@ryot-io/contract/oauth";
import { cursorBindingKey } from "@ryot-io/ryotql/binding";
import type { RyotQLAudience } from "@ryot-io/ryotql/catalog";
import type { PageAudience } from "@ryot-io/ryotql/paging";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { Cache, Context, DateTime, Duration, Effect, Exit, Layer, Result, Schema } from "effect";

import { declaredQueryParameters, DefinitionCatalog } from "#modules/definitions/catalog";
import type { DefinitionReadContext } from "#modules/definitions/read-context";
import { EntitlementService } from "#platform/entitlements";
import { HmacSigner } from "#platform/storage/hmac-signer";

import type { RyotQLAuthorityScope } from "./catalog";
import { ComputedQueries, type ComputedQueryRun } from "./computed";
import { computedPage, type ComputedPageBudget, openComputedPages } from "./computed-page";
import { type DeclaredOwner, RyotQLEngine } from "./engine";
import { invalidQuery, sourceUnavailable } from "./errors";
import { RyotQLSources, type ScriptSource } from "./sources";

const VISITOR_RUN_TIMEOUT_MS = 10_000;

type UserScope = Extract<RyotQLAuthorityScope, { readonly type: "user" }>;

const visitorRun = <A, E, R>(run: Effect.Effect<A, E, R>) =>
	run.pipe(
		Effect.timeoutOrElse({
			duration: Duration.millis(VISITOR_RUN_TIMEOUT_MS),
			orElse: () =>
				Effect.fail(
					new RyotQLBadRequest({
						reason: { code: "query-timeout", limitMs: VISITOR_RUN_TIMEOUT_MS },
					}),
				),
		}),
	);

type RowSchema = {
	readonly matches: (row: unknown) => boolean;
	readonly schema: ReturnType<typeof operationJsonSchemaSchema>;
};

const scriptRowSchemas = (queries: NonNullable<PluginManifest["queries"]>) =>
	new Map(
		Object.values(queries).flatMap((query) =>
			query.kind === "script"
				? [
						[
							query.scriptSlug,
							Object.fromEntries(
								Object.entries(query.result).map(([name, row]): [string, RowSchema] => {
									const schema = operationJsonSchemaSchema(row);
									const decode = Schema.decodeUnknownExit(Schema.toType(schema), {
										onExcessProperty: "error",
									});
									return [name, { schema, matches: (value) => Exit.isSuccess(decode(value)) }];
								}),
							),
						] as const,
					]
				: [],
		),
	);

const checkedRows = (output: unknown, schemas: Readonly<Record<string, RowSchema>>) => {
	const names = Object.keys(schemas);
	if (!isObjectRecord(output) || Object.keys(output).some((name) => !names.includes(name))) {
		return null;
	}
	const rows: Record<string, ReadonlyArray<Readonly<Record<string, unknown>>>> = {};
	for (const [name, { matches }] of Object.entries(schemas)) {
		const items = output[name];
		const objects = isUnknownArray(items) ? items.filter(isObjectRecord) : [];
		if (!isUnknownArray(items) || objects.length !== items.length || !objects.every(matches)) {
			return null;
		}
		rows[name] = objects;
	}
	return rows;
};

export class RyotQLService extends Context.Service<RyotQLService>()(
	"@ryot-io/kernel-backend/modules/ryotql/service/RyotQLService",
	{
		make: Effect.gen(function* () {
			const engine = yield* RyotQLEngine;
			const computed = yield* ComputedQueries;
			const signer = yield* HmacSigner;
			const sources = yield* RyotQLSources;
			const catalogs = yield* DefinitionCatalog;
			const entitlements = yield* EntitlementService;
			const rowSchemas = yield* Cache.makeWith(
				(revisionId: string) =>
					Effect.map(catalogs.revision(revisionId), (revision) =>
						scriptRowSchemas(revision.sections.queries ?? {}),
					),
				{
					capacity: 256,
					timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.infinity),
				},
			);

			const authorizeRequest = Effect.fnUntraced(function* (
				userId: string,
				request: Pick<ExecutionRequest, "source" | "filter" | "arguments">,
				authorization: AuthorizationContext | Pick<AuthorizationContext, "accessClass">,
			) {
				const { source } = request;
				const inner = source.kind === "plugin-draft" ? source.source : source;
				if (
					inner.kind === "inline" &&
					(!("credential" in authorization) || !isFirstPartyCredential(authorization.credential))
				) {
					yield* entitlements.require("pro");
				}
				let declared = null;
				if (source.kind === "plugin") {
					declared = yield* catalogs.declaredQuery(userId, source, source.query).pipe(dieOnDbError);
				} else if (source.kind === "plugin-draft") {
					declared = (yield* sources.draftQuery(userId, source).pipe(dieOnDbError))?.declared;
				}
				const parameters =
					inner.kind === "inline"
						? inner.document.parameters
						: declared && declaredQueryParameters(declared.query);
				for (const required of executionEntitlements(
					parameters ?? undefined,
					request,
					declared?.query.entitlement,
				)) {
					yield* entitlements.require(required);
				}
			});

			const computedRowSchemas = (revisionId: string) =>
				Cache.get(rowSchemas, revisionId).pipe(dieOnDbError);

			const executeScript = Effect.fn("RyotQLService.executeScript")(function* (
				run: {
					readonly ownerIdentity: string;
					readonly startedAt?: DateTime.Utc;
					readonly budget: ComputedPageBudget;
					readonly sourceKind: ExecutionSource["kind"];
					readonly subject: ComputedQueryRun["subject"];
					readonly preferences: Omit<QueryExecution, "now">;
				},
				request: Omit<ExecutionRequest, "source">,
				source: ScriptSource,
			) {
				const { pin, declaration } = source;
				if (request.filter !== undefined || request.sort !== undefined) {
					return yield* invalidQuery("Computed queries have no filter or sort controls");
				}
				const bound = bindArguments(declaration.parameters, request.arguments);
				if (Result.isFailure(bound)) {
					return yield* invalidQuery(argumentIssuesMessage(bound.failure));
				}
				const identity = cursorBindingKey({
					arguments: bound.success,
					sourceIdentity: source.identity,
					ownerIdentity: run.ownerIdentity,
				});
				const pages = yield* openComputedPages(
					request.pages,
					Object.keys(declaration.result),
					identity,
				).pipe(Effect.provideService(HmacSigner, signer));
				const startedAt =
					pages.now === undefined
						? (run.startedAt ?? (yield* DateTime.now))
						: DateTime.makeUnsafe(pages.now);
				const output = yield* computed
					.run({
						pin,
						startedAt,
						subject: run.subject,
						arguments: bound.success,
						scriptSlug: declaration.scriptSlug,
					})
					.pipe(
						Effect.catchTags({
							ComputedQueryUnavailable: () => Effect.fail(sourceUnavailable(run.sourceKind)),
							ComputedQueryFailed: ({ logs }) =>
								Effect.fail(
									new RyotQLInternalError({
										reason: { code: "execution-failed" },
										...(pin.draft ? { logs } : {}),
									}),
								),
						}),
					);
				const schemas = (yield* computedRowSchemas(pin.revisionId)).get(declaration.scriptSlug);
				const rows = schemas && checkedRows(output, schemas);
				if (!rows) {
					return yield* new RyotQLInternalError({ reason: { code: "computed-output-invalid" } });
				}
				return yield* computedPage({
					rows,
					identity,
					budget: run.budget,
					pages: request.pages,
					cursors: pages.cursors,
					execution: { ...run.preferences, now: DateTime.toEpochMillis(startedAt) },
				}).pipe(Effect.provideService(HmacSigner, signer));
			});

			const executeWithScope = (
				scope: UserScope,
				request: ExecutionRequest,
				audience: PageAudience,
			) =>
				engine
					.execute(scope, request, audience)
					.pipe(
						Effect.flatMap((executed) =>
							executed.kind === "document"
								? Effect.succeed(executed.response)
								: executeScript(
										{
											budget: { audience },
											sourceKind: request.source.kind,
											preferences: executed.preferences,
											ownerIdentity: stableStringify(scope),
											subject: {
												type: "user",
												userId: scope.userId,
												accessClass: scope.accessClass,
											},
										},
										request,
										executed.source,
									),
						),
					);

			const executeForUser = (
				userId: string,
				language: null | string,
				audience: RyotQLAudience,
				request: ExecutionRequest,
				pageAudience: PageAudience,
				accessClass: AccessClass = "standard",
				definitionContext?: DefinitionReadContext,
			) =>
				executeWithScope(
					{ userId, language, audience, accessClass, type: "user", definitionContext },
					request,
					pageAudience,
				);

			const executeAuthorized = (
				user: CurrentUserValue,
				audience: RyotQLAudience,
				request: ExecutionRequest,
				authorization: AuthorizationContext | Pick<AuthorizationContext, "accessClass">,
				definitionContext?: DefinitionReadContext,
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
							definitionContext,
						),
					),
				);

			const visitorScript = (
				owner: DeclaredOwner,
				request: Omit<ExecutionRequest, "source">,
				source: ScriptSource,
				page: Pick<Parameters<typeof executeScript>[0], "budget" | "startedAt" | "preferences">,
			) =>
				executeScript(
					{
						...page,
						sourceKind: "plugin",
						ownerIdentity: stableStringify(owner),
						subject: {
							userId: owner.userId,
							plugins: owner.plugins,
							language: owner.language,
							type: "publication-visitor",
						},
					},
					request,
					source,
				).pipe(Effect.catchTag("DemoOperationProtected", Effect.die));

			const executeForVisitor = (
				owner: DeclaredOwner,
				request: Omit<ExecutionRequest, "source">,
				source: ScriptSource,
			) =>
				visitorRun(
					engine
						.ownerPreferences(owner)
						.pipe(
							Effect.flatMap((preferences) =>
								visitorScript(owner, request, source, {
									preferences,
									budget: { audience: "publication" },
								}),
							),
						),
				);

			const captureDeclared = Effect.fn("RyotQLService.captureDeclared")(function* (
				owner: DeclaredOwner,
				document: RyotQLDocument,
				scripts: Readonly<Record<string, ScriptSource>>,
				argumentsValue: ExecutionRequest["arguments"],
				presentationRevisions: Readonly<Record<string, string>>,
				key: (script: string, query: string) => string,
			) {
				const captured = yield* engine.captureDeclared(
					owner,
					document,
					argumentsValue,
					presentationRevisions,
					Object.values(scripts).reduce(
						(count, script) => count + Object.keys(script.declaration.result).length,
						0,
					),
				);
				const { now, ...preferences } = captured.response.execution;
				const data = { ...captured.response.data };
				for (const [name, script] of Object.entries(scripts)) {
					const computedResponse = yield* visitorRun(
						visitorScript(owner, { arguments: argumentsValue }, script, {
							preferences,
							startedAt: DateTime.makeUnsafe(now),
							budget: { shareBytes: captured.shareBytes, key: (query) => key(name, query) },
						}),
					);
					Object.assign(data, computedResponse.data);
				}
				return { data, execution: captured.response.execution } satisfies RyotQLResponse;
			});

			return {
				executeForUser,
				captureDeclared,
				executeForVisitor,
				computedRowSchemas,
				executeDeclared: engine.executeDeclared,
				executeForAdmin: engine.executeForAdmin,
				describeDeclared: engine.describeDeclared,
				describeForAdmin: engine.describeForAdmin,
				execute: (
					user: CurrentUserValue,
					request: ExecutionRequest,
					authorization: AuthorizationContext,
				) => executeAuthorized(user, "kernel", request, authorization),
				executeForPluginAudience: (
					user: CurrentUserValue,
					request: ExecutionRequest,
					authorization: AuthorizationContext | Pick<AuthorizationContext, "accessClass">,
					definitionContext?: DefinitionReadContext,
				) => executeAuthorized(user, "plugin", request, authorization, definitionContext),
				describe: (
					user: CurrentUserValue,
					source: ExecutionSource,
					audience: RyotQLAudience,
					authorization: AuthorizationContext,
					argumentsValue?: ExecutionRequest["arguments"],
				) =>
					authorizeRequest(user.id, { source, arguments: argumentsValue }, authorization).pipe(
						Effect.andThen(
							engine.describeWithScope(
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
		Layer.provide(RyotQLEngine.layer),
		Layer.provide(HmacSigner.layer),
		Layer.provide(RyotQLSources.layer),
		Layer.provide(DefinitionCatalog.layer),
		Layer.provide(EntitlementService.layer),
	);
}
