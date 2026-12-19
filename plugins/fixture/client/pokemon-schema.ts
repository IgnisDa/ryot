import { Schema } from "@ryot-io/plugin-kit/effect";
import { AssetLocator } from "@ryot-io/plugin-kit/schema";

const PokemonArtworkSchema = AssetLocator;
export const PokemonNumberSchema = Schema.NullOr(Schema.Finite);
export const PokemonStringsSchema = Schema.NullOr(Schema.Array(Schema.String));
export const PokemonArtworkListSchema = Schema.NullOr(Schema.Array(PokemonArtworkSchema));
export type PokemonArtworkAsset = Schema.Schema.Type<typeof PokemonArtworkSchema>;
export type PokemonDetailsData = {
	readonly height: typeof PokemonNumberSchema.Type;
	readonly weight: typeof PokemonNumberSchema.Type;
	readonly abilities: typeof PokemonStringsSchema.Type;
};
