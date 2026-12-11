import { describe, expect } from "bun:test";

import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import type { ContractPayload, ContractSuccess } from "@ryot-io/contract/client";
import { RyotQLBadRequest, RyotQLInternalError } from "@ryot-io/contract/modules/ryotql/contract";
import { PluginId, PluginPackageId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import { makeRyotQLApi } from "#/api/ports.test-layer";
import type { ApiScope } from "#/api/scope";
import { PluginQueriesService } from "#/modules/pages/bridge/queries";

const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };
const document = {
	parameters: {
		fields: { title: { type: "string", description: "Title", label: { key: "parameter.title" } } },
	},
	queries: {
		items: {
			from: { alias: "item", table: "item" },
			output: { fields: [], orderBy: [], type: "rows", pagination: { limit: 10, maxLimit: 10 } },
		},
	},
} as const;

type ExecuteRequest = { readonly payload: ContractPayload<"ryotql", "executePlugin"> };
type ExecuteResult = Effect.Effect<
	ContractSuccess<"ryotql", "executePlugin">,
	AuthenticatedApiError
>;

class FakeRyotQLApi extends Context.Service<
	FakeRyotQLApi,
	{ readonly requests: Effect.Effect<ReadonlyArray<ExecuteRequest>> }
>()("@ryot-io/kernel-client/modules/pages/bridge/queries.test/FakeRyotQLApi") {}

const queriesLayer = (reply: () => ExecuteResult) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const requests = yield* Ref.make<ReadonlyArray<ExecuteRequest>>([]);
			return Layer.merge(
				Layer.provide(
					PluginQueriesService.layer,
					makeRyotQLApi({
						executePlugin: (_scope, request) =>
							Ref.update(requests, (all) => [...all, request]).pipe(Effect.andThen(reply())),
					}),
				),
				Layer.succeed(FakeRyotQLApi, { requests: Ref.get(requests) }),
			);
		}),
	);

const failing = (cause: unknown) =>
	queriesLayer(() => Effect.fail(new AuthenticatedApiError({ cause })));

const response = { data: {} };

describe("plugin queries service", () => {
	layer(queriesLayer(() => Effect.succeed(response)))((test) => {
		test.effect(
			"executes the plugin-audience RyotQL endpoint with parameter text in the document's namespace",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginQueriesService;
					const outcome = yield* service.query({
						scope,
						namespace: "plugin-1",
						request: { action: "execute", request: { source: { document, kind: "inline" } } },
					});

					expect(yield* (yield* FakeRyotQLApi).requests).toEqual([
						{
							payload: {
								source: {
									kind: "inline",
									document: {
										...document,
										parameters: {
											fields: {
												title: {
													type: "string",
													description: "Title",
													label: { namespace: "plugin-1", key: "parameter.title" },
												},
											},
										},
									},
								},
							},
						},
					]);
					expect(outcome).toEqual({ response, outcome: "success" });
				}),
			testTimeout,
		);
	});

	layer(queriesLayer(() => Effect.succeed(response)))((test) => {
		test.effect(
			"binds a draft preview's sources to the draft it previews",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginQueriesService;
					const draft = {
						draftRevision: 2,
						pluginId: PluginId.make("drafted"),
						revisionId: PluginRevisionId.make("draft-revision"),
					};
					const plugin = {
						scope: "user",
						query: "items",
						kind: "plugin",
						packageId: PluginPackageId.make("test/drafted"),
					} as const;
					const outcomes = yield* Effect.forEach(
						[
							plugin,
							{
								query: "items",
								kind: "savedView",
								reference: { slug: "items", kind: "kernel" },
							} as const,
						],
						(source) =>
							service.query({
								draft,
								scope,
								namespace: draft.pluginId,
								request: { action: "execute", request: { source } },
							}),
					);
					expect(yield* (yield* FakeRyotQLApi).requests).toEqual([
						{ payload: { source: { ...draft, source: plugin, kind: "plugin-draft" } } },
					]);
					expect(outcomes).toEqual([
						{ response, outcome: "success" },
						{ outcome: "failure", reason: "query-failed" },
					]);
				}),
			testTimeout,
		);
	});

	const expectedFailures = [
		new AuthUnauthorized({ reason: { code: "authentication-required" } }),
		new AuthRateLimited({ reason: { retryAfterMs: 30_000, code: "api-key-rate-limited" } }),
		new RyotQLBadRequest({
			reason: { code: "invalid-query", message: "Query 'items' is not declared" },
		}),
		new RyotQLInternalError({ reason: { code: "execution-failed" } }),
	];

	for (const cause of expectedFailures) {
		layer(failing(cause))((test) => {
			test.effect(
				`classifies ${cause._tag} as query-failed`,
				() =>
					Effect.gen(function* () {
						const service = yield* PluginQueriesService;
						const outcome = yield* service.query({
							scope,
							namespace: "plugin-1",
							request: { action: "execute", request: { source: { document, kind: "inline" } } },
						});

						expect(outcome).toEqual({ outcome: "failure", reason: "query-failed" });
					}),
				testTimeout,
			);
		});
	}

	layer(failing(new TypeError("private network detail")))((test) => {
		test.effect(
			"maps an unexpected failure to transport without leaking its cause",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginQueriesService;
					const outcome = yield* service.query({
						scope,
						namespace: "plugin-1",
						request: { action: "execute", request: { source: { document, kind: "inline" } } },
					});

					expect(outcome).toEqual({ outcome: "failure", reason: "transport" });
				}),
			testTimeout,
		);
	});
});
