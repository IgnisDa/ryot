import { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer, Metric, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";

import { sharingError, unavailable } from "./errors";
import type { SourceImage } from "./resolve";

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const sizes = { item: [300, 450], wide: [1280, 1280] } as const;
export type ImageSize = keyof typeof sizes;

export type PageImage = { readonly size: ImageSize; readonly image: SourceImage };

const encodedBytes = Metric.histogram("ryot.publishing.image_bytes", {
	boundaries: [1024, 16384, 65536, 262144, 1048576],
});

const isManaged = Schema.is(ManagedAssetLocator);

export const imageSource = ({ size, image }: PageImage) =>
	sha256Hex(stableStringify([sizes[size], image]));

/** Encodes an owner's images into small, independent copies without their metadata. */
export class PageImages extends Context.Service<PageImages>()(
	"@ryot-io/kernel-backend/modules/publishing/images/PageImages",
	{
		make: Effect.gen(function* () {
			const assets = yield* ManagedAssetsService;
			const storage = yield* ObjectStorageService;
			const http = yield* HttpClient.HttpClient;

			const collect = Effect.fnUntraced(function* <E>(stream: Stream.Stream<Uint8Array, E>) {
				let total = 0;
				const bytes: Uint8Array[] = [];
				yield* Stream.runForEach(stream, (chunk) => {
					total += chunk.byteLength;
					if (total > MAX_SOURCE_BYTES) {
						return Effect.fail(sharingError("large"));
					}
					bytes.push(chunk);
					return Effect.void;
				});
				return Buffer.concat(bytes);
			});

			const bytes = Effect.fnUntraced(function* (owner: UserId, image: SourceImage) {
				if (typeof image === "string") {
					return Buffer.from(image.slice(image.indexOf(",") + 1), "base64");
				}
				if (isManaged(image)) {
					yield* assets.verifyManagedAssetOwnership(owner, [image]);
					return yield* collect(yield* storage.openObject(image));
				}
				if (!image.url.startsWith("https://")) {
					return yield* sharingError("unavailable");
				}
				const response = yield* http
					.get(image.url)
					.pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));
				return response.status === 200
					? yield* collect(response.stream)
					: yield* sharingError("unavailable");
			});

			/** Null when the image cannot be read; the page then shows the item without it. */
			const encode = Effect.fn("PageImages.encode")(
				function* (owner: UserId, { size, image }: PageImage) {
					const input = yield* bytes(owner, image);
					const [width, height] = sizes[size];
					const jpeg = yield* Effect.tryPromise({
						catch: unavailable,
						try: () =>
							new Bun.Image(input, { maxPixels: 40_000_000 })
								.resize(width, height, { fit: "inside", withoutEnlargement: true })
								.jpeg({ quality: 78 })
								.dataurl(),
					});
					yield* Metric.update(encodedBytes, jpeg.length);
					return jpeg;
				},
				Effect.timeout("6 seconds"),
				Effect.orElseSucceed(() => null),
			);
			return { encode };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
