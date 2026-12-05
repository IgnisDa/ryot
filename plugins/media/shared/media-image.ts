import { Schema } from "@ryot-app/plugin-kit/effect";
import { LocalAssetLocator, RemoteAssetLocator, S3AssetLocator } from "@ryot-app/plugin-kit/schema";

export const mediaImagePurposes = [
	"cover",
	"backdrop",
	"profile",
	"logo",
	"still",
	"screenshot",
	"artwork",
] as const;

export const MediaImagePurposeSchema = Schema.Literals(mediaImagePurposes);
const remoteImageFields = {
	sourceId: Schema.optionalKey(Schema.String),
	largeUrl: Schema.optionalKey(Schema.String),
	language: Schema.optionalKey(Schema.String),
	thumbnailUrl: Schema.optionalKey(Schema.String),
};

const mediaImageVariant = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
	Schema.Struct({ ...fields, purpose: MediaImagePurposeSchema });

export const MediaImageSchema = Schema.Union([
	mediaImageVariant(S3AssetLocator.fields),
	mediaImageVariant(LocalAssetLocator.fields),
	mediaImageVariant({ ...RemoteAssetLocator.fields, ...remoteImageFields }),
]);

export const MediaImageAssetSchema = Schema.Union([
	S3AssetLocator,
	LocalAssetLocator,
	Schema.Struct({ ...RemoteAssetLocator.fields, ...remoteImageFields }),
]);

export const MediaImageListSchema = Schema.NullOr(Schema.Array(MediaImageSchema));

export type MediaImage = Schema.Schema.Type<typeof MediaImageSchema>;
export type MediaImageAsset = Schema.Schema.Type<typeof MediaImageAssetSchema>;

export const providerArtworkAsset = (image: MediaImage) =>
	image.type === "remote" ? { ...image, sourceId: image.sourceId ?? image.url } : null;
