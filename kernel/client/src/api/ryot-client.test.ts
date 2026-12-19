import { describe, expect } from "bun:test";

import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import type { ContractSuccess } from "@ryot-io/contract/client";
import {
	UploadBadRequest,
	type UploadCompletion,
	type UploadIntentResponse,
	UploadInternalError,
} from "@ryot-io/contract/modules/assets/schemas";
import {
	CollectionBadRequest,
	CollectionConflict,
	CollectionResponse,
	MembershipResponse,
	ReorderMembershipResponse,
} from "@ryot-io/contract/modules/collections/schemas";
import { RyotQLBadRequest, RyotQLInternalError } from "@ryot-io/contract/modules/ryotql/contract";
import {
	EntityId,
	EntitySchemaSlug,
	RelationshipId,
	RelationshipSchemaSlug,
} from "@ryot-io/contract/schema/brands";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import type { PluginThemeSnapshot } from "@ryot-io/plugin-client-contract";
import type { Recipe } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { promiseRejection } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime, Result } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import {
	makeCollectionsApi,
	makeEntityWatchService,
	makePublicApi,
	makeRyotQLApi,
	makeUploadsApi,
} from "#/api/ports.test-layer";
import { createKernelRyotClient, createKernelRyotClientStore } from "#/api/ryot-client";
import { ExternalLinkPlatform, ExternalLinks } from "#/modules/external-links/service";
import type { ThemeStore } from "#/modules/theme/store";
import type { ClientRuntime } from "#/runtime";

const scope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };
const document: Recipe<unknown>["document"] = { queries: {} };
const recipe = { document, queries: {}, decode: Result.succeed, parameters: { fields: {} } };
const themeSnapshot: PluginThemeSnapshot = { resolvedMode: "light" };
const theme: ThemeStore = {
	destroy: () => undefined,
	getPreference: () => "light",
	setOverride: () => undefined,
	setPreference: () => undefined,
	subscribe: () => () => undefined,
	getSnapshot: () => themeSnapshot,
};

const fails = (cause: unknown) => Effect.fail(new AuthenticatedApiError({ cause }));

const makeRuntime = (cause: unknown) =>
	ManagedRuntime.make(
		Layer.mergeAll(
			ExternalLinks.layer.pipe(
				Layer.provide(
					Layer.succeed(ExternalLinkPlatform, {
						isNative: true,
						isActive: () => false,
						openBlank: () => null,
						openNative: () => Effect.void,
					}),
				),
			),
			makeCollectionsApi(),
			makeEntityWatchService(),
			makePublicApi(),
			makeUploadsApi(),
			makeRyotQLApi({ execute: () => fails(cause) }),
		),
	);

type UploadStep<A> = Effect.Effect<A, AuthenticatedApiError>;

const intent: UploadIntentResponse = {
	method: "PUT",
	intentId: "intent-1",
	expiresAt: "2026-01-01T00:00:00.000Z",
	headers: { "content-type": "text/csv" },
	uploadUrl: "uploads/intents/intent-1?ticket=signed",
};

const uploadToken = { token: "temporary-1", expiresAt: "2026-01-01T00:00:00.000Z" };
const collection = CollectionResponse.make({
	properties: {},
	providerId: null,
	externalId: null,
	name: "Favorites",
	entitySchemaPluginId: null,
	id: EntityId.make("collection-1"),
	createdAt: "2026-09-07T00:00:00.000Z",
	updatedAt: "2026-09-07T00:00:00.000Z",
	entitySchemaSlug: EntitySchemaSlug.make("collection"),
});
const membership = MembershipResponse.make({
	memberOf: {
		properties: {},
		relationshipSchemaPluginId: null,
		createdAt: "2026-09-07T00:00:00.000Z",
		id: RelationshipId.make("relationship-1"),
		sourceEntityId: EntityId.make("entity-1"),
		targetEntityId: EntityId.make("collection-1"),
		relationshipSchemaSlug: RelationshipSchemaSlug.make("member-of"),
	},
});
const reorderResponse = ReorderMembershipResponse.make({
	orderRevision: 4,
	collectionId: EntityId.make("collection-1"),
});
const reorderInput = {
	expectedRevision: 3,
	entityId: "entity-1",
	collectionId: "collection-1",
	destination: { kind: "end" as const },
};

const makeUploadsRuntime = (
	events: string[],
	steps: {
		readonly putBytes: UploadStep<UploadCompletion>;
		readonly createIntent: UploadStep<ContractSuccess<"uploads", "createIntent">>;
	},
) =>
	ManagedRuntime.make(
		Layer.mergeAll(
			makeCollectionsApi(),
			makeEntityWatchService(),
			makeRyotQLApi(),
			makePublicApi(),
			makeUploadsApi({
				putBytes: (_scope, transfer) => {
					events.push(`put:${transfer.uploadUrl}`);
					return steps.putBytes;
				},
				createIntent: (_scope, request) => {
					events.push(`create-intent:${request.payload.fileName}`);
					return steps.createIntent;
				},
			}),
		),
	);

const source = new Blob(["id,title"], { type: "text/csv" });
const uploadRequest = { source, fileName: "items.csv", contentType: "text/csv" };

describe("kernel Ryot client", () => {
	it.live(
		"exposes the external-link capability on kernel clients",
		() => {
			const calls: unknown[] = [];
			const runtime = makeRuntime(new Error("unused"));
			return Effect.gen(function* () {
				const client = createKernelRyotClient(runtime, scope, theme, (request) =>
					Effect.sync(() => {
						calls.push(request);
						return { outcome: "success" };
					}),
				);
				expect(yield* client.links.open({ url: "https://example.test/path" })).toEqual({
					outcome: "success",
				});
				expect(calls).toEqual([{ url: "https://example.test/path" }]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);
	it.live(
		"routes semantic collection mutations through the scoped collections port",
		() => {
			const calls: unknown[] = [];
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makeEntityWatchService(),
					makeRyotQLApi(),
					makePublicApi(),
					makeUploadsApi(),
					makeCollectionsApi({
						create: (receivedScope, request) => {
							calls.push({ request, method: "create", scope: receivedScope });
							return Effect.succeed(collection);
						},
						createMembership: (receivedScope, request) => {
							calls.push({ request, scope: receivedScope, method: "createMembership" });
							return Effect.succeed(membership);
						},
						deleteMembership: (receivedScope, request) => {
							calls.push({ request, scope: receivedScope, method: "deleteMembership" });
							return Effect.succeed(membership);
						},
						reorderMembership: (receivedScope, request) => {
							calls.push({ request, scope: receivedScope, method: "reorderMembership" });
							return Effect.succeed(reorderResponse);
						},
					}),
				),
			);
			return Effect.gen(function* () {
				const client = createKernelRyotClient(runtime, scope, theme);
				expect(yield* client.collections.create({ name: "Favorites" })).toEqual(collection);
				expect(
					yield* client.collections.upsertMembership({
						entityId: "entity-1",
						collectionId: "collection-1",
					}),
				).toEqual(membership);
				expect(
					yield* client.collections.removeMembership({
						entityId: "entity-1",
						collectionId: "collection-1",
					}),
				).toEqual(membership);
				expect(yield* client.collections.reorderMembership(reorderInput)).toEqual(reorderResponse);
				expect(calls).toEqual([
					{ scope, method: "create", request: { payload: { name: "Favorites" } } },
					{
						scope,
						method: "createMembership",
						request: { payload: { entityId: "entity-1", collectionId: "collection-1" } },
					},
					{
						scope,
						method: "deleteMembership",
						request: { payload: { entityId: "entity-1", collectionId: "collection-1" } },
					},
					{ scope, method: "reorderMembership", request: { payload: reorderInput } },
				]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"classifies collection reorder conflicts",
		() =>
			Effect.gen(function* () {
				for (const [code, reason] of [["order-stale", "collection-stale"]] as const) {
					const runtime = ManagedRuntime.make(
						Layer.mergeAll(
							makeEntityWatchService(),
							makeRyotQLApi(),
							makePublicApi(),
							makeUploadsApi(),
							makeCollectionsApi({
								reorderMembership: () => fails(new CollectionConflict({ reason: { code } })),
							}),
						),
					);
					const result = yield* Effect.result(
						createKernelRyotClient(runtime, scope, theme).collections.reorderMembership(
							reorderInput,
						),
					).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
					expect(result).toMatchObject({ failure: { reason } });
				}
			}),
		testTimeout,
	);

	it.live(
		"sanitizes declared and unexpected collection failures",
		() =>
			Effect.gen(function* () {
				for (const [failure, reason] of [
					[
						new CollectionBadRequest({ reason: { field: "name", code: "name-required" } }),
						"collection-failed",
					],
					[new TypeError("private network detail"), "transport"],
				] as const) {
					const runtime = ManagedRuntime.make(
						Layer.mergeAll(
							makeEntityWatchService(),
							makeRyotQLApi(),
							makePublicApi(),
							makeUploadsApi(),
							makeCollectionsApi({ create: () => fails(failure) }),
						),
					);
					const client = createKernelRyotClient(runtime, scope, theme);
					const result = yield* Effect.result(
						client.collections.create({ name: "Favorites" }),
					).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
					expect(result).toMatchObject({ failure: { reason } });
				}
			}),
		testTimeout,
	);

	it.live(
		"reuses one client for equivalent API scopes and separates users",
		() => {
			const runtime = makeRuntime(new Error("not used"));
			return Effect.sync(() => {
				// This focused runtime provides the services used by the kernel client adapter.
				// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
				const store = createKernelRyotClientStore(runtime as ClientRuntime, theme);
				const first = store.get(scope);
				expect(store.get({ ...scope })).toBe(first);
				expect(first.hostServices).toEqual<unknown>({ scope, runtime });
				expect(store.get({ ...scope, userId: "user-2" })).not.toBe(first);
				expect(store.get(scope)).not.toBe(first);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"attaches synchronous watches by scope without acquiring a session for each client",
		() => {
			const calls: unknown[] = [];
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makeCollectionsApi(),
					makeRyotQLApi(),
					makePublicApi(),
					makeUploadsApi(),
					makeEntityWatchService({
						acquire: () => {
							throw new Error("Client construction must not acquire a session");
						},
						watch: (receivedScope, interest, onUpdate) => {
							calls.push({ interest, scope: receivedScope });
							onUpdate({ entityId: "a", reason: "translated" });
							return {
								update: (next) => calls.push(next),
								dispose: () => {
									calls.push("disposed");
								},
							};
						},
					}),
				),
			);
			return Effect.sync(() => {
				const first = createKernelRyotClient(runtime, scope, theme);
				const second = createKernelRyotClient(runtime, { ...scope }, theme);
				expect(calls).toEqual([]);
				const updates: unknown[] = [];
				const interest = { visible: [], foreground: ["a"] };
				const handle = first.entities.watch(interest, (update) => updates.push(update));
				second.entities.watch(interest, () => {});
				handle.update({ foreground: [], visible: ["b"] });
				handle.dispose();
				expect(calls).toEqual([
					{ scope, interest },
					{ scope, interest },
					{ foreground: [], visible: ["b"] },
					"disposed",
				]);
				expect(updates).toEqual([{ entityId: "a", reason: "translated" }]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);
	const managedAssets = [
		{ type: "local", key: "permanent/local.png" },
		{ type: "s3", key: "permanent/remote.png" },
	] as const;
	const managedAssetResolutions = [
		{
			asset: managedAssets[0],
			expiresAt: "2026-09-04T12:15:00.000Z",
			url: "https://ryot.example/api/uploads/local/download?key=permanent/local.png",
		},
		{
			asset: managedAssets[1],
			expiresAt: "2026-09-04T12:15:00.000Z",
			url: "https://s3.example/permanent/remote.png",
		},
	] as const;
	const declaredFailures = [
		new AuthUnauthorized({ reason: { code: "authentication-required" } }),
		new AuthRateLimited({ reason: { retryAfterMs: 30_000, code: "api-key-rate-limited" } }),
		new RyotQLBadRequest({
			reason: { code: "invalid-query", message: "Query 'items' is not declared" },
		}),
		new RyotQLInternalError({ reason: { code: "execution-failed" } }),
	];

	for (const failure of declaredFailures) {
		it.live(
			`classifies ${failure._tag} as query-failed`,
			() => {
				const runtime = makeRuntime(failure);
				const client = createKernelRyotClient(runtime, scope, theme);
				const query = Effect.runPromise(client.data.query(recipe, {}));
				return Effect.map(
					promiseRejection(() => query),
					(error) => expect(error).toMatchObject({ reason: "query-failed" }),
				).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
			},
			testTimeout,
		);
	}

	it.live(
		"classifies an unexpected failure as transport",
		() => {
			const runtime = makeRuntime(new TypeError("private network detail"));
			const client = createKernelRyotClient(runtime, scope, theme);
			const query = Effect.runPromise(client.data.query(recipe, {}));
			return Effect.map(
				promiseRejection(() => query),
				(error) => expect(error).toMatchObject({ reason: "transport" }),
			).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"interrupts a query with the caller signal",
		() => {
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makeCollectionsApi(),
					makeEntityWatchService(),
					makePublicApi(),
					makeUploadsApi(),
					makeRyotQLApi({ execute: () => Effect.never }),
				),
			);
			const controller = new AbortController();
			const reason = new DOMException("Caller canceled", "AbortError");
			const client = createKernelRyotClient(runtime, scope, theme);
			const query = Effect.runPromise(client.data.query(recipe, {}), { signal: controller.signal });

			controller.abort(reason);

			return Effect.map(
				promiseRejection(() => query),
				(error) => {
					assert(error instanceof Error);
					expect(error.message).toMatch(/interrupted/);
				},
			).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"resolves managed assets through the authenticated upload port",
		() => {
			const calls: Array<{ readonly request: unknown; readonly scope: typeof scope }> = [];
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makeCollectionsApi(),
					makeEntityWatchService(),
					makeRyotQLApi(),
					makePublicApi(),
					makeUploadsApi({
						resolveDownloads: (receivedScope, request) => {
							calls.push({ request, scope: receivedScope });
							return Effect.succeed(
								managedAssets.map((asset, index) => ({
									asset,
									expiresAt: managedAssetResolutions[index]?.expiresAt ?? "",
									downloadUrl:
										index === 0
											? "/uploads/local/download?key=permanent/local.png"
											: "https://s3.example/permanent/remote.png",
								})),
							);
						},
					}),
				),
			);
			return Effect.gen(function* () {
				const client = createKernelRyotClient(runtime, scope, theme);
				expect(yield* client.assets.resolve(managedAssets)).toEqual(managedAssetResolutions);
				expect(calls).toEqual([{ scope, request: { payload: { assets: [...managedAssets] } } }]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"interrupts authenticated asset resolution on cancellation",
		() => {
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makeCollectionsApi(),
					makeEntityWatchService(),
					makePublicApi(),
					makeUploadsApi({ resolveDownloads: () => Effect.never }),
					makeRyotQLApi(),
				),
			);
			const controller = new AbortController();
			const reason = new DOMException("Caller canceled", "AbortError");
			const client = createKernelRyotClient(runtime, scope, theme);
			const resolution = Effect.runPromise(
				client.assets.resolve([{ type: "local", key: "permanent/local.png" }]),
				{ signal: controller.signal },
			);

			controller.abort(reason);

			return Effect.map(
				promiseRejection(() => resolution),
				(error) => {
					assert(error instanceof Error);
					expect(error.message).toMatch(/interrupted/);
				},
			).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	for (const failure of [
		new AuthUnauthorized({ reason: { code: "authentication-required" } }),
		new AuthRateLimited({ reason: { retryAfterMs: 30_000, code: "api-key-rate-limited" } }),
		new UploadBadRequest({ reason: { code: "asset-forbidden" } }),
		new UploadInternalError({ reason: { code: "unexpected-error" } }),
	]) {
		it.live(
			`classifies ${failure._tag} as asset-failed`,
			() => {
				const runtime = ManagedRuntime.make(
					Layer.mergeAll(
						makeCollectionsApi(),
						makeEntityWatchService(),
						makeRyotQLApi(),
						makePublicApi(),
						makeUploadsApi({ resolveDownloads: () => fails(failure) }),
					),
				);
				return Effect.gen(function* () {
					const client = createKernelRyotClient(runtime, scope, theme);
					expect(
						yield* Effect.flip(
							client.assets.resolve([{ type: "local", key: "permanent/local.png" }]),
						),
					).toMatchObject({ reason: "asset-failed" });
				}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
			},
			testTimeout,
		);
	}

	it.live(
		"classifies an unexpected asset failure as transport",
		() => {
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makeCollectionsApi(),
					makeRyotQLApi(),
					makeEntityWatchService(),
					makePublicApi(),
					makeUploadsApi({
						resolveDownloads: () => fails(new TypeError("private network detail")),
					}),
				),
			);
			return Effect.gen(function* () {
				const client = createKernelRyotClient(runtime, scope, theme);
				expect(
					yield* Effect.flip(
						client.assets.resolve([{ type: "local", key: "permanent/local.png" }]),
					),
				).toMatchObject({ reason: "transport" });
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);
});

describe("kernel temporary uploads", () => {
	it.live(
		"creates an intent, then transfers the bytes with its headers to complete it",
		() => {
			const events: string[] = [];
			const transfers: unknown[] = [];
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makeCollectionsApi(),
					makeEntityWatchService(),
					makeRyotQLApi(),
					makePublicApi(),
					makeUploadsApi({
						createIntent: (_scope, request) => {
							events.push(`create-intent:${request.payload.fileName}`);
							return Effect.succeed(intent);
						},
						putBytes: (_scope, transfer) => {
							events.push(`put:${transfer.uploadUrl}`);
							transfers.push(transfer);
							return Effect.succeed(uploadToken);
						},
					}),
				),
			);
			return Effect.gen(function* () {
				const client = createKernelRyotClient(runtime, scope, theme);
				expect(yield* client.uploads.uploadTemporary(uploadRequest)).toEqual(uploadToken);

				expect(events).toEqual([
					"create-intent:items.csv",
					"put:uploads/intents/intent-1?ticket=signed",
				]);
				expect(transfers).toEqual([
					{
						source,
						contentType: "text/csv",
						headers: { ...intent.headers },
						uploadUrl: "uploads/intents/intent-1?ticket=signed",
					},
				]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"classifies a declared intent failure as operation-failed and skips the transfer",
		() => {
			const events: string[] = [];
			const runtime = makeUploadsRuntime(events, {
				putBytes: Effect.succeed(uploadToken),
				createIntent: fails(
					new UploadBadRequest({
						reason: { contentType: "text/csv", code: "unsupported-file-type" },
					}),
				),
			});
			return Effect.gen(function* () {
				const client = createKernelRyotClient(runtime, scope, theme);
				expect(yield* Effect.flip(client.uploads.uploadTemporary(uploadRequest))).toMatchObject({
					reason: "operation-failed",
				});

				expect(events).toEqual(["create-intent:items.csv"]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"classifies an unexpected intent failure as transport",
		() => {
			const events: string[] = [];
			const runtime = makeUploadsRuntime(events, {
				putBytes: Effect.succeed(uploadToken),
				createIntent: fails(new TypeError("private network detail")),
			});
			return Effect.gen(function* () {
				const client = createKernelRyotClient(runtime, scope, theme);
				expect(yield* Effect.flip(client.uploads.uploadTemporary(uploadRequest))).toMatchObject({
					reason: "transport",
				});
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"classifies a rejected byte transfer apart from an unreachable server",
		() =>
			Effect.gen(function* () {
				const rejected: string[] = [];
				const rejectedRuntime = makeUploadsRuntime(rejected, {
					putBytes: fails(403),
					createIntent: Effect.succeed(intent),
				});
				yield* Effect.gen(function* () {
					const client = createKernelRyotClient(rejectedRuntime, scope, theme);
					expect(yield* Effect.flip(client.uploads.uploadTemporary(uploadRequest))).toMatchObject({
						reason: "operation-failed",
					});
					expect(rejected).toEqual([
						"create-intent:items.csv",
						"put:uploads/intents/intent-1?ticket=signed",
					]);
				}).pipe(Effect.ensuring(Effect.promise(() => rejectedRuntime.dispose())));

				const offline: string[] = [];
				const offlineRuntime = makeUploadsRuntime(offline, {
					createIntent: Effect.succeed(intent),
					putBytes: fails(new TypeError("Failed to fetch")),
				});
				yield* Effect.gen(function* () {
					const client = createKernelRyotClient(offlineRuntime, scope, theme);
					expect(yield* Effect.flip(client.uploads.uploadTemporary(uploadRequest))).toMatchObject({
						reason: "transport",
					});
					expect(offline).toEqual([
						"create-intent:items.csv",
						"put:uploads/intents/intent-1?ticket=signed",
					]);
				}).pipe(Effect.ensuring(Effect.promise(() => offlineRuntime.dispose())));
			}),
		testTimeout,
	);

	it.live(
		"rejects a completion that resolves to a managed asset instead of a token",
		() => {
			const events: string[] = [];
			const runtime = makeUploadsRuntime(events, {
				createIntent: Effect.succeed(intent),
				putBytes: Effect.succeed({ type: "local", key: "assets/items.csv" }),
			});
			return Effect.gen(function* () {
				const client = createKernelRyotClient(runtime, scope, theme);
				expect(yield* Effect.flip(client.uploads.uploadTemporary(uploadRequest))).toMatchObject({
					reason: "malformed-result",
				});
				expect(events).toEqual([
					"create-intent:items.csv",
					"put:uploads/intents/intent-1?ticket=signed",
				]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);
});

describe("kernel permanent uploads", () => {
	it.live(
		"returns a managed locator through the uploads API",
		() => {
			const events: unknown[] = [];
			const asset = { type: "local" as const, key: "permanent/items.csv" };
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makeCollectionsApi(),
					makeEntityWatchService(),
					makeRyotQLApi(),
					makePublicApi(),
					makeUploadsApi({
						putBytes: () => Effect.succeed(asset),
						createIntent: (_scope, request) => {
							events.push({ kind: request.payload.kind, name: request.payload.fileName });
							return Effect.succeed(intent);
						},
					}),
				),
			);
			return Effect.gen(function* () {
				const client = createKernelRyotClient(runtime, scope, theme);
				expect(yield* client.uploads.uploadPermanent(uploadRequest)).toEqual(asset);
				expect(events).toEqual([{ kind: "permanent", name: "items.csv" }]);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);
});
