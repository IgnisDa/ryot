import {
	type ManagedAssetLocator,
	UploadBadRequest,
} from "@ryot-io/contract/modules/assets/schemas";
import { Clock, Context, Effect, Layer, Stream } from "effect";

import { LocalStorageService } from "#platform/storage/local-storage";
import { S3Service } from "#platform/storage/s3";

type ObjectByteLimit = { readonly maxBytes: number } | { readonly exactBytes: number };

const limitBytes = (stream: Stream.Stream<Uint8Array, unknown>, limit: ObjectByteLimit) => {
	let size = 0;
	let rejection: undefined | UploadBadRequest;
	const reject = (error: UploadBadRequest) => {
		rejection ??= error;
		return Effect.fail(error);
	};
	const violation = () =>
		reject(
			new UploadBadRequest({
				reason:
					"exactBytes" in limit
						? { actualBytes: size, code: "upload-size-mismatch", expectedBytes: limit.exactBytes }
						: { actualBytes: size, code: "upload-too-large", maxBytes: limit.maxBytes },
			}),
		);
	const maxBytes = "exactBytes" in limit ? limit.exactBytes : limit.maxBytes;
	const bounded = stream.pipe(
		Stream.tapError((error) =>
			Effect.sync(() => {
				if (error instanceof UploadBadRequest) {
					rejection ??= error;
				}
			}),
		),
		Stream.mapEffect((chunk) => {
			size += chunk.byteLength;
			return size > maxBytes ? violation() : Effect.succeed(chunk);
		}),
		Stream.concat(
			Stream.fromEffectDrain(
				Effect.suspend(() =>
					"exactBytes" in limit && size !== limit.exactBytes ? violation() : Effect.void,
				),
			),
		),
	);
	return { bounded, rejection: () => rejection };
};

const writeFailure = (rejection: undefined | UploadBadRequest, error: unknown) =>
	rejection
		? Effect.fail(rejection)
		: Effect.logError("object write failed", error).pipe(
				Effect.andThen(Effect.fail(new UploadBadRequest({ reason: { code: "upload-failed" } }))),
			);

export class ObjectStorageService extends Context.Service<ObjectStorageService>()(
	"@ryot-io/kernel-backend/modules/assets/storage/object-storage/ObjectStorageService",
	{
		make: Effect.gen(function* () {
			const s3Service = yield* S3Service;
			const localStorage = yield* LocalStorageService;

			const openObject = Effect.fn("ObjectStorageService.openObject")(function* (
				locator: ManagedAssetLocator,
			) {
				return yield* locator.type === "local"
					? localStorage.openObject(locator.key)
					: s3Service.openObject(locator.key);
			});

			const writeObject = Effect.fn("ObjectStorageService.writeObject")(function* (
				locator: ManagedAssetLocator,
				stream: Stream.Stream<Uint8Array, unknown>,
				contentType: string,
				limit: ObjectByteLimit,
			) {
				const { bounded, rejection } = limitBytes(stream, limit);
				const write: Effect.Effect<unknown, unknown> =
					locator.type === "local"
						? localStorage.writeObject(locator.key, bounded)
						: s3Service
								.writeObject(locator.key, bounded, contentType)
								.pipe(
									Effect.catchCause((cause) =>
										s3Service
											.deleteObject(locator.key)
											.pipe(Effect.ignore, Effect.andThen(Effect.failCause(cause))),
									),
								);
				yield* write.pipe(Effect.catch((error) => writeFailure(rejection(), error)));
			});

			const writeObjectIfAbsent = Effect.fn("ObjectStorageService.writeObjectIfAbsent")(function* (
				locator: ManagedAssetLocator,
				stream: Stream.Stream<Uint8Array, unknown>,
				contentType: string,
				size: number,
			) {
				const { bounded, rejection } = limitBytes(stream, { exactBytes: size });
				const write: Effect.Effect<boolean, unknown> =
					locator.type === "local"
						? localStorage.writeObjectIfAbsent(locator.key, bounded)
						: s3Service.writeObjectIfAbsent(locator.key, bounded, contentType, size);
				return yield* write.pipe(Effect.catch((error) => writeFailure(rejection(), error)));
			});

			const permanentStorageProvider = Effect.succeed(
				s3Service.isConfigured ? ("s3" as const) : ("local" as const),
			);

			const statObject = Effect.fn("ObjectStorageService.statObject")(function* (
				locator: ManagedAssetLocator,
			) {
				const info = yield* locator.type === "local"
					? localStorage.statObject(locator.key)
					: s3Service.statObject(locator.key);
				return { size: Number(info.size), contentType: locator.type === "s3" ? info.type : null };
			});

			const deleteObject = Effect.fn("ObjectStorageService.deleteObject")(function* (
				locator: ManagedAssetLocator,
			) {
				yield* locator.type === "local"
					? localStorage.deleteObject(locator.key)
					: s3Service.deleteObject(locator.key);
			});

			const resolveLocalDownload = Effect.fn("ObjectStorageService.resolveLocalDownload")(
				function* (method: string, url: string) {
					const target = yield* localStorage.verifyDownloadTarget(
						method,
						url,
						Math.floor((yield* Clock.currentTimeMillis) / 1000),
					);
					const path = yield* localStorage
						.resolveObjectPath(target.key)
						.pipe(
							Effect.mapError(
								() => new UploadBadRequest({ reason: { code: "invalid-download-target" } }),
							),
						);
					const info = yield* localStorage
						.statObject(target.key)
						.pipe(
							Effect.mapError(
								() => new UploadBadRequest({ reason: { code: "invalid-download-target" } }),
							),
						);
					return { path, size: Number(info.size), contentType: target.contentType };
				},
			);

			return {
				openObject,
				statObject,
				writeObject,
				deleteObject,
				writeObjectIfAbsent,
				resolveLocalDownload,
				permanentStorageProvider,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
