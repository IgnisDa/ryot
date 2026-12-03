import { Schema } from "@ryot-app/plugin-kit/effect";
import { AssetLocator } from "@ryot-app/plugin-kit/schema";

export const PokemonArtworkSchema = AssetLocator;
export const PokemonNumberSchema = Schema.NullOr(Schema.Finite);
export const PokemonStringsSchema = Schema.NullOr(Schema.Array(Schema.String));
export const PokemonArtworkListSchema = Schema.NullOr(Schema.Array(PokemonArtworkSchema));
export const PokemonDetailsSchema = Schema.Struct({
	height: PokemonNumberSchema,
	weight: PokemonNumberSchema,
	abilities: PokemonStringsSchema,
});

export type PokemonDetailsData = Schema.Schema.Type<typeof PokemonDetailsSchema>;
export type PokemonArtworkAsset = Schema.Schema.Type<typeof PokemonArtworkSchema>;
