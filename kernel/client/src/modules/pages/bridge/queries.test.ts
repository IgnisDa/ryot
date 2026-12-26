import { describe, expect } from "bun:test";

import type { ContractPayload, ContractSuccess } from "@ryot-io/contract/client";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import { PluginId, PluginPackageId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";

import { AuthenticatedApi, AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import type { ApiScope } from "#/api/scope";
import { pluginQueryOutcome } from "#/modules/pages/bridge/queries";

const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };
const makeStorage = () => {
	const sent = new Set<string>();
	return {
		documentSent: (_scope: ApiScope, fingerprint: string) =>
			Effect.sync(() => sent.has(fingerprint)),
		setDocumentSent: (_scope: ApiScope, fingerprint: string, added: boolean) =>
			Effect.sync(() => {
				if (added) {
					sent.add(fingerprint);
				} else {
					sent.delete(fingerprint);
				}
			}),
	};
};
const storage = makeStorage();
const document = {
	parameters: {
		fields: { title: { type: "string", description: "Title", label: { key: "parameter.title" } } },
	},
	queries: {
		items: {
			from: { alias: "item", table: "item" },
			output: { fields: [], orderBy: [], type: "rows", pagination: { limit: 10 } },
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
				makeAuthenticatedApiStub({
					ryotql: {
						executePlugin: (_scope, request) =>
							Ref.update(requests, (all) => [...all, request]).pipe(Effect.andThen(reply())),
					},
				}),
				Layer.succeed(FakeRyotQLApi, { requests: Ref.get(requests) }),
			);
		}),
	);

const failing = (cause: unknown) =>
	queriesLayer(() => Effect.fail(new AuthenticatedApiError({ cause })));

const response = { data: {} };

describe("plugin query outcome", () => {
	layer(queriesLayer(() => Effect.succeed(response)))((test) => {
		test.effect(
			"executes the plugin-audience RyotQL endpoint with parameter text in the document's namespace",
			() =>
				Effect.gen(function* () {
					const api = yield* AuthenticatedApi;
					const outcome = yield* pluginQueryOutcome(api, {
						scope,
						storage,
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
					const api = yield* AuthenticatedApi;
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
							pluginQueryOutcome(api, {
								draft,
								scope,
								storage,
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

	const forgotten = Effect.fail(
		new AuthenticatedApiError({
			cause: new RyotQLBadRequest({ reason: { code: "document-not-remembered" } }),
		}),
	);
	const replies = [Effect.succeed(response), Effect.succeed(response), forgotten];
	layer(queriesLayer(() => replies.shift() ?? Effect.succeed(response)))((test) => {
		test.effect(
			"uploads a large document once, and again when the server no longer holds it",
			() =>
				Effect.gen(function* () {
					const api = yield* AuthenticatedApi;
					const kept = makeStorage();
					const large = {
						queries: Object.fromEntries(
							Array.from({ length: 20 }, (_, index) => [`items${index}`, document.queries.items]),
						),
					};
					const read = pluginQueryOutcome(api, {
						scope,
						storage: kept,
						namespace: "plugin-1",
						request: {
							action: "execute",
							request: { source: { kind: "inline", document: large } },
						},
					});
					for (let visit = 0; visit < 3; visit += 1) {
						expect(yield* read).toEqual({ response, outcome: "success" });
					}
					const sources = (yield* (yield* FakeRyotQLApi).requests).map(
						({ payload }) => payload.source.kind,
					);
					expect(sources).toEqual(["inline", "remembered", "remembered", "inline"]);
				}),
			testTimeout,
		);
	});

	layer(failing(new TypeError("private network detail")))((test) => {
		test.effect(
			"maps an unexpected failure to transport without leaking its cause",
			() =>
				Effect.gen(function* () {
					const api = yield* AuthenticatedApi;
					const outcome = yield* pluginQueryOutcome(api, {
						scope,
						storage,
						namespace: "plugin-1",
						request: { action: "execute", request: { source: { document, kind: "inline" } } },
					});

					expect(outcome).toEqual({ outcome: "failure", reason: "transport" });
				}),
			testTimeout,
		);
	});
});
