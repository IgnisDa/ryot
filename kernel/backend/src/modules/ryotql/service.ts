import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { dieOnDbError } from "@ryot-io/contract/errors";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { operationJsonSchemaSchema } from "@ryot-io/contract/modules/plugins/query-rows";
import { RyotQLInternalError } from "@ryot-io/contract/modules/ryotql/contract";
import type { QueryExecution } from "@ryot-io/contract/modules/ryotql/language";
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

import { DefinitionCatalog } from "#modules/definitions/catalog";
import type { DefinitionReadContext } from "#modules/definitions/read-context";
import { EntitlementService } from "#platform/entitlements";
import { HmacSigner } from "#platform/storage/hmac-signer";

import type { RyotQLAuthorityScope } from "./catalog";
import { ComputedQueries, type ComputedQueryRun } from "./computed";
import { computedPage, type ComputedPageBudget, openComputedPages } from "./computed-page";
import { RyotQLEngine } from "./engine";
import { invalidQuery, sourceUnavailable } from "./errors";
import { type ResolvedSource, RyotQLSources, type ScriptSource } from "./sources";

type UserScope = Extract<RyotQLAuthorityScope, { readonly type: "user" }>;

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
				scope: UserScope,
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
				const resolution =
					source.kind === "plugin" || source.kind === "plugin-draft"
						? yield* Effect.result(sources.resolve(scope, source).pipe(dieOnDbError))
						: undefined;
				const resolved =
					resolution && Result.isSuccess(resolution) ? resolution.success : undefined;
				const declaredParameters =
					resolved?.kind === "script"
						? resolved.declaration.parameters
						: resolved?.document.parameters;
				const parameters = inner.kind === "inline" ? inner.document.parameters : declaredParameters;
				const entitlement =
					resolved?.kind === "script" ? resolved.declaration.entitlement : resolved?.entitlement;
				for (const required of executionEntitlements(parameters, request, entitlement)) {
					yield* entitlements.require(required);
				}
				return resolution === undefined ? undefined : yield* Effect.fromResult(resolution);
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
				resolved?: ResolvedSource,
			) =>
				engine
					.execute(scope, request, audience, resolved)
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

			const executeAuthorized = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				audience: RyotQLAudience,
				request: ExecutionRequest,
				authorization: AuthorizationContext | Pick<AuthorizationContext, "accessClass">,
				restricted: boolean,
				definitionContext?: DefinitionReadContext,
			) {
				const scope: UserScope = {
					audience,
					restricted,
					type: "user",
					userId: user.id,
					definitionContext,
					accessClass: authorization.accessClass,
					language: user.preferences.contentLanguage,
				};
				const resolved = yield* authorizeRequest(scope, request, authorization);
				return yield* executeWithScope(scope, request, "screen", resolved);
			});

			const describe = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				source: ExecutionSource,
				audience: RyotQLAudience,
				authorization: AuthorizationContext,
				argumentsValue?: ExecutionRequest["arguments"],
			) {
				const scope: UserScope = {
					audience,
					type: "user",
					userId: user.id,
					accessClass: authorization.accessClass,
					language: user.preferences.contentLanguage,
				};
				const resolved = yield* authorizeRequest(
					scope,
					{ source, arguments: argumentsValue },
					authorization,
				);
				return yield* engine.describeWithScope(scope, source, argumentsValue, resolved);
			});

			return {
				describe,
				executeForUser,
				computedRowSchemas,
				executeForAdmin: engine.executeForAdmin,
				describeForAdmin: engine.describeForAdmin,
				execute: (
					user: CurrentUserValue,
					request: ExecutionRequest,
					authorization: AuthorizationContext,
					restricted: boolean,
				) => executeAuthorized(user, "kernel", request, authorization, restricted),
				executeForPluginAudience: (
					user: CurrentUserValue,
					request: ExecutionRequest,
					authorization: AuthorizationContext | Pick<AuthorizationContext, "accessClass">,
					restricted: boolean,
					definitionContext?: DefinitionReadContext,
				) =>
					executeAuthorized(user, "plugin", request, authorization, restricted, definitionContext),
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
