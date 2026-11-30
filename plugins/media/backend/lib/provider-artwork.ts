import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import type {
	ProviderDefinition,
	ProviderDetailsChildEntity,
	ProviderDetailsResult,
	ProviderManifest,
} from "@ryot-app/plugin-backend-sdk/provider";
import { asRecord, jsonValueSchema } from "@ryot-app/plugin-backend-sdk/wire";

import { MediaImageListSchema, providerArtworkAsset } from "../../shared/media-image";
import { toMediaSandboxError } from "./failures";

const decodeProperties = Schema.decodeUnknownEffect(Schema.Record(Schema.String, jsonValueSchema));
const decodeArtwork = Schema.decodeUnknownEffect(MediaImageListSchema);

export const withProviderArtwork = <Failure>(
	run: ProviderDefinition<ProviderManifest, "details", Failure>["run"],
) =>
	Effect.fnUntraced(function* (...args: Parameters<typeof run>) {
		const details = yield* run(...args);
		const separate = Effect.fnUntraced(function* (
			value: ProviderDetailsResult | ProviderDetailsChildEntity,
		) {
			const { images, ...properties } = asRecord(value.properties) ?? {};
			const artwork = yield* decodeArtwork(images ?? null);
			const assets = (artwork ?? []).flatMap((image) => {
				const asset = providerArtworkAsset(image);
				return asset ? [asset] : [];
			});
			return { assets, properties: yield* decodeProperties(properties) };
		}, Effect.mapError(toMediaSandboxError));

		const child = (
			value: ProviderDetailsChildEntity,
		): Effect.Effect<ProviderDetailsChildEntity, ReturnType<typeof toMediaSandboxError>> =>
			Effect.gen(function* () {
				const artwork = yield* separate(value);
				const children = yield* Effect.forEach(value.childEntities ?? [], child);
				const episode =
					value.entitySchemaSlug === "show-episode" || value.entitySchemaSlug === "podcast-episode";
				return {
					...value,
					...artwork,
					properties: episode
						? { ...artwork.properties, primaryArtworkSourceId: artwork.assets[0]?.sourceId ?? null }
						: artwork.properties,
					...(value.childEntities ? { childEntities: children } : {}),
				};
			});

		const artwork = yield* separate(details);
		const children = yield* Effect.forEach(details.childEntities ?? [], child);
		return {
			...details,
			...artwork,
			...(details.childEntities ? { childEntities: children } : {}),
		};
	});
