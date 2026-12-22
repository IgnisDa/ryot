import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { SandboxRunError } from "@ryot-io/contract/errors";
import type {
	SearchProviderEntitiesBody,
	SearchProviderEntitiesResponse,
} from "@ryot-io/contract/modules/entity-providers/schemas";
import {
	ProviderEntityBadRequest,
	ProviderEntityNotFound,
} from "@ryot-io/contract/modules/entity-providers/schemas";
import { EntitySchemaSlug, type SandboxScriptId } from "@ryot-io/contract/schema/brands";
import {
	materializePropertySchemaChoices,
	type PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { parsePropertyValues } from "@ryot-io/contract/schema/property-values";
import {
	providerSearchOptionsResultSchema,
	providerSearchResultSchema,
} from "@ryot-io/plugin-backend-sdk/provider";
import { generateId } from "better-auth";
import { Clock, Context, Duration, Effect, Layer, Result, Schema } from "effect";

import { ContentReportsRepository } from "#modules/content-reports/repository";
import {
	PluginRuntimeResolver,
	UnsupportedProviderOperationError,
} from "#modules/plugins/catalog/runtime-resolver";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import { sandboxExecutionFailure } from "#modules/scripts/executions/result";
import { SandboxRepository } from "#modules/scripts/registry/repository";

const SEARCH_OPTIONS_CACHE_TTL = Duration.hours(24);
const SEARCH_OPTIONS_CACHE_ENTRIES = 256;

const decodeProviderSearchResult = Schema.decodeUnknownEffect(providerSearchResultSchema);
const providerNotFound = (providerId: SearchProviderEntitiesBody["providerId"]) =>
	new ProviderEntityNotFound({ reason: { providerId, code: "provider-not-found" } });
const decodeCachedSources = (value: null | string) => {
	if (value === null) {
		return null;
	}
	const decoded = Schema.decodeResult(Schema.fromJsonString(providerSearchOptionsResultSchema))(
		value,
	);
	return Result.isSuccess(decoded) ? decoded.success.sources : null;
};

export class ProviderEntitySearchService extends Context.Service<ProviderEntitySearchService>()(
	"@ryot-io/kernel-backend/modules/entities/providers/search-service/ProviderEntitySearchService",
	{
		make: Effect.gen(function* () {
			const optionsCache = new Map<
				string,
				{ readonly value: string; readonly expiresAt: number }
			>();
			const calls = yield* ScriptCalls;
			const scripts = yield* SandboxRepository;
			const contentReports = yield* ContentReportsRepository;
			const pluginRuntime = yield* PluginRuntimeResolver;

			const runProvider = Effect.fn("ProviderEntitySearchService.runProvider")(function* (
				userId: CurrentUserValue["id"],
				scriptId: SandboxScriptId,
				input: { readonly input: unknown; readonly operation: "search" | "search-options" },
			) {
				const principal = yield* scripts
					.pinnedPrincipal(scriptId, { userId, type: "user" })
					.pipe(Effect.catchTag("SandboxRunError", () => Effect.succeed(null)));
				if (principal === null) {
					return {
						...sandboxExecutionFailure(
							new SandboxRunError({
								kind: "missing-artifact",
								message: "Provider script is unavailable",
							}),
						),
						output: undefined,
					};
				}
				return yield* calls.run(
					{
						input,
						principal,
						lane: "interactive",
						executionId: `provider-${input.operation}-${generateId()}`,
					},
					Schema.Unknown,
				);
			});

			const resolveSearch = Effect.fn("ProviderEntitySearchService.resolveSearch")(function* (
				userId: CurrentUserValue["id"],
				providerId: SearchProviderEntitiesBody["providerId"],
			) {
				const provider = yield* pluginRuntime.findProviderAvailableToUser(userId, providerId);
				if (!provider) {
					return yield* providerNotFound(providerId);
				}

				const resolved = yield* pluginRuntime.resolveUserSearchScript(userId, providerId).pipe(
					Effect.mapError((error) => {
						if (!(error instanceof UnsupportedProviderOperationError)) {
							return error;
						}
						if (error.reason === "inactive_provider") {
							return providerNotFound(providerId);
						}
						return new ProviderEntityBadRequest({
							reason: { providerId, code: "search-unsupported" },
						});
					}),
				);
				return { provider, resolved };
			});

			const materializeSearchOptionsSchema = Effect.fn(
				"ProviderEntitySearchService.materializeSearchOptionsSchema",
			)(function* (
				user: CurrentUserValue,
				providerId: SearchProviderEntitiesBody["providerId"],
				optionsSchema: PropertySchema,
			) {
				const staticSchema = materializePropertySchemaChoices(optionsSchema, {});
				if (Result.isSuccess(staticSchema)) {
					return staticSchema.success;
				}

				const searchOptionsScript = yield* pluginRuntime
					.resolveUserSearchOptionsScript(user.id, providerId)
					.pipe(
						Effect.tapError((error) =>
							Effect.logError("provider search options script resolution failed", error),
						),
						Effect.mapError((error) =>
							error instanceof UnsupportedProviderOperationError
								? new ProviderEntityBadRequest({ reason: { code: "search-options-unavailable" } })
								: error,
						),
					);
				const cacheKey = `${providerId}:${searchOptionsScript.id}`;
				const now = yield* Clock.currentTimeMillis;
				const cached = optionsCache.get(cacheKey);
				const cachedSources = decodeCachedSources(
					cached !== undefined && cached.expiresAt > now ? cached.value : null,
				);
				if (cachedSources !== null) {
					const materialized = materializePropertySchemaChoices(optionsSchema, cachedSources);
					if (Result.isSuccess(materialized)) {
						return materialized.success;
					}
					yield* Effect.logError(
						"cached provider search options could not be materialized",
						materialized.failure,
					);
				}

				const execution = yield* runProvider(user.id, searchOptionsScript.id, {
					input: {},
					operation: "search-options",
				});
				if (execution.error) {
					yield* Effect.logError("provider search options execution failed", execution.error);
					return yield* new ProviderEntityBadRequest({
						reason: { code: "search-options-unavailable" },
					});
				}

				const decoded = Schema.decodeUnknownResult(providerSearchOptionsResultSchema)(
					execution.output,
				);
				if (Result.isFailure(decoded)) {
					yield* Effect.logError(
						"provider search options result could not be decoded",
						decoded.failure,
					);
					return yield* new ProviderEntityBadRequest({
						reason: { code: "search-options-unavailable" },
					});
				}
				const materialized = materializePropertySchemaChoices(
					optionsSchema,
					decoded.success.sources,
				);
				if (Result.isFailure(materialized)) {
					yield* Effect.logError(
						"provider search options result could not be materialized",
						materialized.failure,
					);
					return yield* new ProviderEntityBadRequest({
						reason: { code: "search-options-unavailable" },
					});
				}
				const encoded = yield* Schema.encodeEffect(
					Schema.fromJsonString(providerSearchOptionsResultSchema),
				)(decoded.success).pipe(Effect.orDie);
				// Oldest first, so the map stays bounded however many scripts ever ask.
				optionsCache.delete(cacheKey);
				optionsCache.set(cacheKey, {
					value: encoded,
					expiresAt: now + Duration.toMillis(SEARCH_OPTIONS_CACHE_TTL),
				});
				for (const oldest of optionsCache.keys()) {
					if (optionsCache.size <= SEARCH_OPTIONS_CACHE_ENTRIES) {
						break;
					}
					optionsCache.delete(oldest);
				}
				return materialized.success;
			});

			const resolveSearchOptionsSchema = Effect.fn(
				"ProviderEntitySearchService.resolveSearchOptionsSchema",
			)(function* (user: CurrentUserValue, providerId: SearchProviderEntitiesBody["providerId"]) {
				const { resolved } = yield* resolveSearch(user.id, providerId);
				return resolved.optionsSchema === null
					? null
					: yield* materializeSearchOptionsSchema(user, providerId, resolved.optionsSchema);
			});

			const search = Effect.fn("ProviderEntitySearchService.search")(function* (
				user: CurrentUserValue,
				input: SearchProviderEntitiesBody,
				restricted: boolean,
			) {
				const { provider, resolved } = yield* resolveSearch(user.id, input.providerId);
				let options: undefined | Record<string, unknown>;
				if (resolved.optionsSchema === null) {
					if (input.options !== undefined) {
						return yield* new ProviderEntityBadRequest({
							reason: { providerId: input.providerId, code: "search-options-unsupported" },
						});
					}
				} else if (
					input.options === undefined &&
					Result.isFailure(materializePropertySchemaChoices(resolved.optionsSchema, {}))
				) {
					options = undefined;
				} else {
					const schema =
						input.options === undefined
							? resolved.optionsSchema
							: yield* materializeSearchOptionsSchema(
									user,
									input.providerId,
									resolved.optionsSchema,
								);
					options = yield* parsePropertyValues({
						propertiesSchema: schema,
						kind: "Provider search options",
						properties: input.options ?? {},
					}).pipe(
						Effect.tapError((error) =>
							Effect.logWarning("invalid provider search options", { issues: error.issues }),
						),
						Effect.mapError(
							() => new ProviderEntityBadRequest({ reason: { code: "invalid-search-options" } }),
						),
					);
				}
				const execution = yield* runProvider(user.id, resolved.id, {
					operation: "search",
					input: {
						restricted,
						page: input.page,
						query: input.query,
						pageSize: input.pageSize,
						...(options === undefined ? {} : { options }),
					},
				});
				if (execution.error) {
					yield* Effect.logError("provider search execution failed", execution.error);
					const missing = execution.error.data;
					if (missing?.code === "missing-required-config" && missing.keys?.length) {
						const configNames = yield* pluginRuntime.resolveConfigKeyLabels(
							resolved.pluginRevisionId,
							missing.keys,
						);
						return yield* new ProviderEntityBadRequest({
							reason: { code: "search-failed", cause: { configNames, code: "missing-config" } },
						});
					}
					return yield* new ProviderEntityBadRequest({
						reason: { code: "search-failed", cause: { code: "provider-error" } },
					});
				}
				const result = yield* decodeProviderSearchResult(execution.output).pipe(
					Effect.tapError((error) => Effect.logError("invalid provider search result", error)),
					Effect.mapError(
						() => new ProviderEntityBadRequest({ reason: { code: "invalid-search-result" } }),
					),
				);
				const hidden = yield* contentReports.hiddenExternalIds(
					user.id,
					provider.id,
					result.items.map((item) => item.externalId),
				);
				return {
					providerId: provider.id,
					providerName: provider.name,
					items: result.items.filter((item) => !hidden.has(item.externalId)),
					...(result.details ? { details: result.details } : {}),
					rootEntitySchemaSlug: EntitySchemaSlug.make(provider.rootEntitySchemaSlug),
				} satisfies SearchProviderEntitiesResponse;
			});

			return { search, resolveSearchOptionsSchema };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
