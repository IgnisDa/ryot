import { describe, expect } from "bun:test";

import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import type { ContractSuccess } from "@ryot-io/contract/client";
import {
	UploadBadRequest,
	type UploadCompletion,
	UploadInternalError,
} from "@ryot-io/contract/modules/assets/schemas";
import { CollectionConflict } from "@ryot-io/contract/modules/collections/schemas";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import type { PluginThemeSnapshot } from "@ryot-io/plugin-client-contract";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import {
	makeAuthenticatedApiStub,
	makeEntityWatchService,
	makePublicApi,
	uploadsTestLayer,
} from "#/api/ports.test-layer";
import { createKernelRyotClient } from "#/api/ryot-client";
import type { ThemeStore } from "#/modules/theme/store";

const scope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };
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

type UploadStep<A> = Effect.Effect<A, AuthenticatedApiError>;

const uploadToken = { token: "temporary-1", expiresAt: "2026-01-01T00:00:00.000Z" };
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
			makeEntityWatchService(),
			makeAuthenticatedApiStub(),
			makePublicApi(),
			uploadsTestLayer({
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
		"classifies collection reorder conflicts",
		() =>
			Effect.gen(function* () {
				for (const [code, reason] of [["order-stale", "collection-stale"]] as const) {
					const runtime = ManagedRuntime.make(
						Layer.mergeAll(
							makeEntityWatchService(),
							makePublicApi(),
							uploadsTestLayer(),
							makeAuthenticatedApiStub({
								collections: {
									reorderMembership: () => fails(new CollectionConflict({ reason: { code } })),
								},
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
		"attaches synchronous watches by scope without acquiring a session for each client",
		() => {
			const calls: unknown[] = [];
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makePublicApi(),
					uploadsTestLayer(),
					makeAuthenticatedApiStub(),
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
				const interest = { assets: [], visible: [], foreground: ["a"] };
				const handle = first.entities.watch(interest, (update) => updates.push(update));
				second.entities.watch(interest, () => {});
				handle.update({ foreground: [], visible: ["b"] });
				handle.dispose();
				expect(calls).toEqual([
					{ scope, interest },
					{ scope, interest },
					{ assets: [], foreground: [], visible: ["b"] },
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

	it.live(
		"resolves managed assets through the authenticated upload port",
		() => {
			const calls: Array<{ readonly request: unknown; readonly scope: typeof scope }> = [];
			const runtime = ManagedRuntime.make(
				Layer.mergeAll(
					makeEntityWatchService(),
					makePublicApi(),
					uploadsTestLayer(),
					makeAuthenticatedApiStub({
						uploads: {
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
						makeEntityWatchService(),
						makePublicApi(),
						uploadsTestLayer(),
						makeAuthenticatedApiStub({ uploads: { resolveDownloads: () => fails(failure) } }),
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
});

describe("kernel temporary uploads", () => {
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
});
