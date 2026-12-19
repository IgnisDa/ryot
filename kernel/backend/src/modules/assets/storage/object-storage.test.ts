import { expect } from "bun:test";

import { UploadBadRequest } from "@ryot-io/contract/modules/assets/schemas";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref, Stream } from "effect";

import { writeFailed } from "#platform/storage/errors";
import { LocalStorageService } from "#platform/storage/local-storage";
import { S3Service } from "#platform/storage/s3";

import { ObjectStorageService } from "./object-storage";

const mockLocalStorage = Layer.mock(LocalStorageService);
const mockS3 = Layer.mock(S3Service);

class FakeS3 extends Context.Service<
	FakeS3,
	{ readonly deletedKeys: Effect.Effect<ReadonlyArray<string>> }
>()("@ryot-io/kernel-backend/modules/assets/storage/object-storage.test/FakeS3") {}

const makeSelectionLayer = (isS3Configured: boolean) =>
	ObjectStorageService.layer.pipe(
		Layer.provide(Layer.mergeAll(mockLocalStorage({}), mockS3({ isConfigured: isS3Configured }))),
	);

const boundedWriteLayer = ObjectStorageService.layer.pipe(
	Layer.provideMerge(
		Layer.unwrap(
			Effect.gen(function* () {
				const deleted = yield* Ref.make<ReadonlyArray<string>>([]);
				return Layer.mergeAll(
					mockLocalStorage({}),
					Layer.succeed(FakeS3, { deletedKeys: Ref.get(deleted) }),
					mockS3({
						isConfigured: true,
						deleteObject: (key) => Ref.update(deleted, (keys) => [...keys, key]),
						writeObject: (_key, stream) =>
							Stream.runDrain(stream).pipe(Effect.mapError(() => writeFailed())),
					}),
				);
			}),
		),
	),
);

layer(makeSelectionLayer(true))((test) => {
	test.effect(
		"prefers S3 storage for permanent uploads",
		() =>
			Effect.gen(function* () {
				const service = yield* ObjectStorageService;
				expect(yield* service.permanentStorageProvider).toBe("s3");
			}),
		testTimeout,
	);
});

layer(makeSelectionLayer(false))((test) => {
	test.effect(
		"falls back to local storage for permanent uploads",
		() =>
			Effect.gen(function* () {
				const service = yield* ObjectStorageService;
				expect(yield* service.permanentStorageProvider).toBe("local");
			}),
		testTimeout,
	);
});

layer(boundedWriteLayer)((test) => {
	test.effect(
		"rejects bytes past the limit and deletes the partial S3 object",
		() =>
			Effect.gen(function* () {
				const service = yield* ObjectStorageService;
				const exit = yield* Effect.exit(
					service.writeObject(
						{ type: "s3", key: "temporary/archive.zip" },
						Stream.make(new Uint8Array(2), new Uint8Array(2)),
						"application/zip",
						{ maxBytes: 3 },
					),
				);
				assertExitFails(
					exit,
					new UploadBadRequest({
						reason: { maxBytes: 3, actualBytes: 4, code: "upload-too-large" },
					}),
				);
				expect(yield* (yield* FakeS3).deletedKeys).toEqual(["temporary/archive.zip"]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects a write that ends before its exact size",
		() =>
			Effect.gen(function* () {
				const service = yield* ObjectStorageService;
				const exit = yield* Effect.exit(
					service.writeObject(
						{ type: "s3", key: "permanent/short.png" },
						Stream.make(new Uint8Array(2)),
						"image/png",
						{ exactBytes: 3 },
					),
				);
				assertExitFails(
					exit,
					new UploadBadRequest({
						reason: { actualBytes: 2, expectedBytes: 3, code: "upload-size-mismatch" },
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"keeps an upload rejection raised by the caller's stream",
		() =>
			Effect.gen(function* () {
				const service = yield* ObjectStorageService;
				const expired = new UploadBadRequest({
					reason: { intentId: "intent-1", code: "intent-expired" },
				});
				const exit = yield* Effect.exit(
					service.writeObject(
						{ type: "s3", key: "permanent/leased.png" },
						Stream.concat(Stream.make(new Uint8Array(1)), Stream.fail(expired)),
						"image/png",
						{ exactBytes: 3 },
					),
				);
				assertExitFails(exit, expired);
			}),
		testTimeout,
	);

	test.effect(
		"reports a provider failure within the limit as a failed upload",
		() =>
			Effect.gen(function* () {
				const service = yield* ObjectStorageService;
				const exit = yield* Effect.exit(
					service.writeObject(
						{ type: "s3", key: "permanent/broken.png" },
						Stream.concat(Stream.make(new Uint8Array(1)), Stream.fail("connection reset")),
						"image/png",
						{ exactBytes: 3 },
					),
				);
				assertExitFails(exit, new UploadBadRequest({ reason: { code: "upload-failed" } }));
			}),
		testTimeout,
	);
});
