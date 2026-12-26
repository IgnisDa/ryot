import { describe, expect } from "bun:test";

import { stampRyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import {
	column,
	defineQueryContract,
	defineRecipe,
	eq,
	type Recipe,
	selectedField,
	selectedRows,
	selectRecipe,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { bindDocument, validateAuthoredDocument } from "@ryot-io/ryotql/binding";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Result, Schema } from "effect";

import { createTestRyotAdapter } from "../testing";
import { createRyotClient } from "./client";
import { RyotClientError } from "./errors";

const document: Recipe<string>["document"] = { queries: {} };
const recipe: Recipe<string> = {
	document,
	queries: {},
	parameters: { fields: {} },
	decode: (response) =>
		Result.map(
			Schema.decodeUnknownResult(Schema.Struct({ value: Schema.String }))(response),
			({ value }) => value,
		),
};
const bindingNow = new Date("2026-01-01T00:00:00Z");
const asset = { type: "local", key: "permanent/image.png" } as const;
const resolution = {
	asset,
	expiresAt: "2026-01-01T00:15:00.000Z",
	url: "https://ryot.test/api/uploads/local/download?key=permanent%2Fimage.png",
};

describe("Effect-native client capabilities", () => {
	it.effect(
		"refreshes host screens only after changes",
		() =>
			Effect.gen(function* () {
				let refreshes = 0;
				const listener = { hint: () => undefined, refresh: () => Effect.sync(() => refreshes++) };
				for (const outcome of [
					{ kind: "saved" },
					{ kind: "removed" },
					{ kind: "cancelled" },
				] as const) {
					refreshes = 0;
					const client = createRyotClient(
						createTestRyotAdapter({ addToCollection: () => Effect.succeed(outcome) }),
					);
					const unsubscribe = client.mutationCompleted.subscribe(listener);
					yield* client.screens.addToCollection({ entityId: "entity-1" });
					expect(refreshes).toBe(outcome.kind === "cancelled" ? 0 : 1);
					unsubscribe();
				}

				refreshes = 0;
				const client = createRyotClient(
					createTestRyotAdapter({
						changeCollectionMembers: () => Effect.succeed({ kind: "changed" }),
					}),
				);
				const unsubscribe = client.mutationCompleted.subscribe(listener);
				expect(
					yield* client.screens.changeCollectionMembers({
						kind: "remove",
						collectionId: "collection-1",
						entityIds: ["entity-1", "entity-2"],
					}),
				).toEqual({ kind: "changed" });
				expect(refreshes).toBe(1);
				unsubscribe();
			}),
		testTimeout,
	);
	it.effect(
		"does not publish mutation refresh for read-only context operations",
		() =>
			Effect.gen(function* () {
				let refreshes = 0;
				const client = createRyotClient(
					createTestRyotAdapter({
						invokeOperation: () => Effect.succeed({ value: "result", committed: { events: [] } }),
					}),
				);
				const unsubscribe = client.mutationCompleted.subscribe({
					hint: () => undefined,
					refresh: () =>
						Effect.sync(() => {
							refreshes++;
						}),
				});
				const request = {
					input: null,
					contract: defineOperationContract({
						input: Schema.Null,
						output: Schema.String,
						operationSlug: "context",
						packageId: PluginPackageId.make("ryot/other"),
					}),
				};
				yield* client.operations.invoke({ ...request, refreshOnSuccess: false });
				expect(refreshes).toBe(0);
				yield* client.operations.invoke(request);
				expect(refreshes).toBe(1);
				unsubscribe();
			}),
		testTimeout,
	);
	it.live(
		"validates collection edit requests before the adapter and decodes outcomes",
		() =>
			Effect.gen(function* () {
				const calls: unknown[] = [];
				const client = createRyotClient(
					createTestRyotAdapter({
						editCollection: (request) =>
							Effect.sync(() => {
								calls.push(request);
								return { kind: "saved", collectionId: "collection-1" };
							}),
					}),
				);

				expect(yield* client.screens.editCollection({})).toEqual<unknown>({
					kind: "saved",
					collectionId: "collection-1",
				});
				expect(calls).toEqual([{}]);
				const renamed = { name: "Renamed", collectionId: "c-1" };
				expect(yield* Effect.flip(client.screens.editCollection(renamed))).toMatchObject({
					reason: "invalid-input",
				});
				expect(calls).toHaveLength(1);

				const malformed = createRyotClient(
					createTestRyotAdapter({
						editCollection: () => Effect.succeed({ kind: "saved", name: "Renamed" }),
					}),
				);
				expect(yield* Effect.flip(malformed.screens.editCollection({}))).toMatchObject({
					reason: "malformed-result",
				});
			}),
		testTimeout,
	);
	it.live(
		"validates external links before adapter access and decodes launch results",
		() =>
			Effect.gen(function* () {
				const calls: unknown[] = [];
				const client = createRyotClient(
					createTestRyotAdapter({
						openExternalLink: (request) =>
							Effect.sync(() => {
								calls.push(request);
								return { outcome: "success" };
							}),
					}),
				);
				for (const url of [
					"/relative",
					"javascript:alert(1)",
					"data:text/html,hello",
					"file:///tmp/file",
					"https://",
					"",
				]) {
					expect(yield* Effect.flip(client.links.open({ url }))).toMatchObject({
						reason: "invalid-request",
					});
				}
				expect(calls).toEqual([]);
				for (const url of ["http://example.test/path", "https://example.test/path?q=a#b"]) {
					expect(yield* client.links.open({ url })).toEqual({ outcome: "success" });
				}
				expect(calls).toEqual([
					{ url: "http://example.test/path" },
					{ url: "https://example.test/path?q=a#b" },
				]);
				const missing = createRyotClient(createTestRyotAdapter());
				expect(
					yield* Effect.flip(missing.links.open({ url: "https://example.test" })),
				).toMatchObject({ reason: "unsupported-capability" });
				const malformed = createRyotClient(
					createTestRyotAdapter({ openExternalLink: () => Effect.void }),
				);
				expect(
					yield* Effect.flip(malformed.links.open({ url: "https://example.test" })),
				).toMatchObject({ reason: "malformed-result" });
				for (const reason of ["activation-required", "link-open-failed"] as const) {
					const failing = createRyotClient(
						createTestRyotAdapter({
							openExternalLink: () => Effect.fail(new RyotClientError({ reason: reason })),
						}),
					);
					expect(
						yield* Effect.flip(failing.links.open({ url: "https://example.test" })),
					).toMatchObject({ reason });
				}
			}),
		testTimeout,
	);

	it.effect(
		"transports static parameters and selected paging for server binding",
		() =>
			Effect.gen(function* () {
				const fields = parameters({
					fields: {
						name: {
							type: "string",
							description: "Exact name",
							validation: { required: true },
							label: { key: "parameter.name" },
						},
						ids: {
							type: "array",
							description: "Selected IDs",
							label: { key: "parameter.ids" },
							items: {
								type: "string",
								description: "Entity ID",
								label: { key: "parameter.id" },
								validation: { required: true },
							},
						},
					},
				});
				const entity = table("entity", "entity");
				const authored = defineRecipe({
					parameters: fields.schema,
					queries: {
						items: selectedRows(entity, {
							limit: 2,
							where: eq(column(entity, "name"), fields.value("name")),
							selection: { id: selectedField(column(entity, "id"), Schema.String) },
						}),
					},
				});
				const selected = selectRecipe(authored, "items");
				const client = createRyotClient(
					createTestRyotAdapter({
						describe: (request) => {
							expect(request.arguments).toEqual({ name: "needle" });
							return Effect.succeed({ sort: [], filter: [], parameters: { fields: {} } });
						},
						query: (request) =>
							Effect.sync(() => {
								if (request.source.kind !== "inline") {
									throw new Error("Expected inline source");
								}
								expect(request.source.document).toEqual(authored.document);
								expect(request.source.query).toBe("items");
								expect(request.arguments).toEqual({ name: "needle", ids: ["one", "two"] });
								expect(request.source.document.queries["items"]?.where).toMatchObject({
									right: { name: "name", type: "parameter" },
								});
								const bound = Result.getOrThrow(
									Result.flatMap(
										validateAuthoredDocument(
											stampRyotQLDocument("plugin", request.source.document),
										),
										(validated) =>
											bindDocument(validated, request, {
												now: bindingNow,
												reportingTimeZone: "UTC",
											}),
									),
								);
								expect(bound.document.queries["items"]).toMatchObject({
									output: { pagination: { limit: 3, after: "cursor" } },
									where: { right: { type: "literal", value: "needle" } },
								});
								return {
									data: {
										items: {
											type: "rows",
											items: [{ id: "one" }],
											pageInfo: { limit: 3, hasMore: false, nextCursor: null },
										},
									},
								};
							}),
					}),
				);
				expect(
					(yield* client.data.query(
						selected,
						{ name: "needle", ids: ["one", "two"] },
						{ pages: { items: { limit: 3, after: "cursor" } } },
					)).items,
				).toEqual([{ id: "one" }]);
				yield* client.data.describe(
					{ kind: "inline", document: authored.document },
					{ name: "needle" },
				);
			}),
		testTimeout,
	);

	it.live(
		"validates before invoking adapters and retains the public failure reasons",
		() =>
			Effect.gen(function* () {
				let calls = 0;
				const client = createRyotClient(
					createTestRyotAdapter({
						invokeOperation: () =>
							Effect.sync(() => {
								calls++;
								return { value: { greeting: 42 }, committed: { events: [] } };
							}),
					}),
				);
				const output = Schema.Struct({ greeting: Schema.String });
				const invalidUpload = {
					fileName: "x",
					contentType: "text/plain",
					// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- The test feeds a non-Blob to trigger runtime input validation
					source: "not a Blob" as unknown as Blob,
				};
				expect(
					yield* Effect.flip(
						client.operations.invoke({
							input: Number.NaN,
							contract: defineOperationContract({
								output,
								input: Schema.Finite,
								operationSlug: "greet",
								packageId: PluginPackageId.make("test/fixture"),
							}),
						}),
					),
				).toMatchObject({ reason: "invalid-input" });
				expect(calls).toBe(0);
				expect(
					yield* Effect.flip(
						client.operations.invoke({
							input: {},
							contract: defineOperationContract({
								output,
								operationSlug: "greet",
								input: Schema.Struct({}),
								packageId: PluginPackageId.make("test/fixture"),
							}),
						}),
					),
				).toMatchObject({ reason: "malformed-result" });
				expect(calls).toBe(1);
				expect(yield* Effect.flip(client.collections.create({ name: "Favorites" }))).toMatchObject({
					reason: "unsupported-capability",
				});
				expect(yield* Effect.flip(client.uploads.uploadTemporary(invalidUpload))).toMatchObject({
					reason: "invalid-input",
				});
				expect(yield* Effect.flip(client.uploads.uploadPermanent(invalidUpload))).toMatchObject({
					reason: "invalid-input",
				});
			}),
		testTimeout,
	);

	it.live(
		"signals completed mutations only after valid output",
		() =>
			Effect.gen(function* () {
				let hints = 0;
				const client = createRyotClient(
					createTestRyotAdapter({
						invokeOperation: ({ input }) => {
							expect(input).toBe("7");
							return Effect.succeed({
								committed: { events: [] },
								value: { count: "8", label: null },
							});
						},
					}),
				);
				client.mutationCompleted.subscribe({
					hint: () => undefined,
					refresh: () => Effect.sync(() => hints++),
				});
				expect(
					yield* client.operations.invoke({
						input: 7,
						contract: defineOperationContract({
							operationSlug: "save",
							input: Schema.FiniteFromString,
							packageId: PluginPackageId.make("test/fixture"),
							output: Schema.Struct({
								count: Schema.FiniteFromString,
								label: Schema.optional(Schema.String),
							}),
						}),
					}),
				).toEqual({ count: 8, label: undefined });
				expect(
					yield* Effect.flip(
						client.operations.invoke({
							input: 7,
							contract: defineOperationContract({
								operationSlug: "save",
								output: Schema.Finite,
								input: Schema.FiniteFromString,
								packageId: PluginPackageId.make("test/fixture"),
							}),
						}),
					),
				).toMatchObject({ reason: "malformed-result" });
				expect(hints).toBe(1);
			}),
		testTimeout,
	);

	it.live(
		"preserves tagged failures and normalizes unexpected adapter failures",
		() =>
			Effect.gen(function* () {
				const failure = new RyotClientError({ reason: "asset-failed" });
				const canonical = createRyotClient(
					createTestRyotAdapter({ resolveAssets: () => Effect.fail(failure) }),
				);
				const unexpected = createRyotClient(
					createTestRyotAdapter({
						query: () => {
							throw new Error("network details");
						},
					}),
				);
				expect(yield* Effect.flip(canonical.assets.resolve([asset]))).toBe(failure);
				expect(yield* Effect.flip(unexpected.data.query(recipe, {}))).toMatchObject({
					reason: "transport",
				});
			}),
		testTimeout,
	);

	it.live(
		"rejects incomplete inventories and results from other iOS activity actions",
		() =>
			Effect.gen(function* () {
				for (const value of [
					{ status: "done" },
					{ status: "done", activities: undefined },
					{ status: "done", activities: null },
					{ status: "done", activities: {} },
					{ status: "done", activities: [{ key: "one", state: "invalid" }] },
					{ status: "done", activities: [{ state: "active" }] },
					{ status: "done", activities: [{ key: "one" }] },
					...[
						"available",
						"disabled",
						"foreground-required",
						"capacity",
						"active",
						"ended",
						"dismissed",
					].map((status) => ({ status })),
				]) {
					const client = createRyotClient(
						createTestRyotAdapter({ iosLiveActivity: () => Effect.succeed(value) }),
					);
					expect(
						yield* Effect.flip(
							client.iosLiveActivities.list({ pluginId: PluginId.make("fixture") }),
						),
					).toMatchObject({ reason: "malformed-result" });
				}
			}),
		testTimeout,
	);

	it.live(
		"keeps upload bytes and validates upload results",
		() =>
			Effect.gen(function* () {
				const source = new Blob(["id,title"], { type: "text/csv" });
				const uploads: Array<{ readonly action: string }> = [];
				const client = createRyotClient(
					createTestRyotAdapter({
						resolveAssets: () =>
							Effect.succeed([{ ...resolution, asset: { type: "local", key: "other.png" } }]),
						upload: (request) =>
							Effect.sync(() => {
								uploads.push(request);
								if (request.action === "temporary") {
									expect(request.source).toBe(source);
									return {
										action: "temporary",
										token: { token: "temporary-1", expiresAt: "2026-01-01T00:00:00.000Z" },
									};
								}
								expect(request.source).toBe(source);
								return { asset, action: "permanent" };
							}),
					}),
				);
				expect(
					yield* client.uploads.uploadTemporary({
						source,
						fileName: "items.csv",
						contentType: "text/csv",
					}),
				).toMatchObject({ token: "temporary-1" });
				expect(
					yield* client.uploads.uploadPermanent({
						source,
						fileName: "items.csv",
						contentType: "text/csv",
					}),
				).toEqual(asset);
				expect(uploads.map(({ action }) => action)).toEqual(["temporary", "permanent"]);
				expect(
					yield* Effect.flip(
						createRyotClient(
							createTestRyotAdapter({
								upload: () => Effect.succeed({ asset, action: "permanent" }),
							}),
						).uploads.uploadTemporary({ source, fileName: "items.csv", contentType: "text/csv" }),
					),
				).toMatchObject({ reason: "malformed-result" });
				expect(yield* Effect.flip(client.assets.resolve([asset]))).toMatchObject({
					reason: "malformed-result",
				});
			}),
		testTimeout,
	);

	it("normalizes and disposes synchronous entity interest subscriptions", () => {
		let disposed = 0;
		const seen: unknown[] = [];
		const client = createRyotClient(
			createTestRyotAdapter({
				watchEntities: (interest) => {
					seen.push(interest);
					return {
						update: (next) => seen.push(next),
						dispose: () => {
							disposed++;
						},
					};
				},
			}),
		);
		const subscription = client.entities.watch(
			{ foreground: ["a", "b"], visible: ["c", "a", "c"] },
			() => {},
		);
		expect(seen).toEqual([{ assets: [], visible: ["c"], foreground: ["a", "b"] }]);
		subscription.dispose();
		subscription.dispose();
		expect(disposed).toBe(1);
		expect(() => subscription.update({ visible: [], foreground: [] })).toThrow(
			new RyotClientError({ reason: "disposed" }),
		);
	});
});

describe("declared queries", () => {
	it.effect(
		"sends plugin and kernel declared sources and decodes with the query's contract",
		() =>
			Effect.gen(function* () {
				const requests: unknown[] = [];
				const client = createRyotClient(
					createTestRyotAdapter({
						query: (request) =>
							Effect.sync(() => {
								requests.push(request);
								return {
									data: {
										totals: {
											type: "rows",
											items: [{ count: 3 }],
											pageInfo: { limit: 5, hasMore: false, nextCursor: null },
										},
									},
								};
							}),
					}),
				);
				const contract = defineQueryContract({
					result: { totals: Schema.Struct({ count: Schema.Finite }) },
				});
				const plugin = {
					kind: "plugin",
					query: "totals",
					scope: "system",
					packageId: PluginPackageId.make("test/fixture"),
				} as const;
				const pages = { totals: { limit: 5 } };
				expect(
					(yield* client.data.queryDeclared(contract, plugin, {}, { pages })).totals.items,
				).toEqual([{ count: 3 }]);
				expect(requests).toEqual([{ pages, arguments: {}, source: plugin }]);
				const error = yield* client.data.queryDeclared(recipe, plugin, {}).pipe(Effect.flip);
				expect(error.reason).toBe("malformed-result");
			}),
		testTimeout,
	);
});
