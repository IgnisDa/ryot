import { defineProviderOperation } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { strictStruct } from "@ryot-app/plugin-kit/schema";

import {
	API_BASE_URL,
	integerValue,
	intersectEntries,
	loadIndexEntries,
	loadJson,
	loadResource,
	type PokeApiEntry,
	PokeApiError,
	type PokeApiHost,
	searchPage,
	stringValue,
	titleCase,
	toEntries,
} from "../../../lib/vendors/pokeapi";

const ALTERNATE_FORM_ID_START = 10_000;

const searchOptionsSchema = strictStruct({
	includeAlternateForms: Schema.optional(Schema.Boolean),
	typeNames: Schema.optional(Schema.Array(Schema.String)),
});

const loadTypeEntries = (host: PokeApiHost, typeName: string) =>
	loadJson(host, `${API_BASE_URL}/type/${encodeURIComponent(typeName)}`).pipe(
		Effect.map((payload) => {
			const slots = asRecord(payload)?.["pokemon"];
			return toEntries(asArray(slots).map((slot: unknown) => asRecord(slot)?.["pokemon"]));
		}),
	);

const loadPokemon = (host: PokeApiHost, externalId: string) =>
	loadResource(host, "pokemon", "Pokémon", externalId);

const namesFrom = (value: unknown, key: string) =>
	asArray(value).flatMap((item) => {
		const name = stringValue(asRecord(asRecord(item)?.[key])?.["name"]);
		return name ? [name] : [];
	});

const artworkUrl = (pokemon: Record<string, unknown>) => {
	const sprites = asRecord(pokemon["sprites"]);
	const official = asRecord(asRecord(sprites?.["other"])?.["official-artwork"]);
	return stringValue(official?.["front_default"]) ?? stringValue(sprites?.["front_default"]);
};

const toSearchItem = (host: PokeApiHost, entry: PokeApiEntry) =>
	loadPokemon(host, String(entry.id)).pipe(
		Effect.map((pokemon) => {
			const imageUrl = artworkUrl(pokemon);
			const types = namesFrom(pokemon["types"], "type").map(titleCase);
			return {
				title: titleCase(entry.name),
				externalId: String(entry.id),
				...(imageUrl === null ? {} : { imageUrl }),
				metadata:
					types.length === 0
						? ([`#${entry.id}`] as const)
						: ([`#${entry.id}`, types.join(", ")] as const),
			};
		}),
	);

export const search = defineProviderOperation("search", (input, host) =>
	Effect.gen(function* () {
		const options = yield* Schema.decodeEffect(searchOptionsSchema)(input.options ?? {});
		const typeNames = options.typeNames ?? [];
		const candidates =
			typeNames.length === 0
				? yield* loadIndexEntries(host, "pokemon")
				: intersectEntries(
						yield* Effect.forEach(typeNames, (typeName) => loadTypeEntries(host, typeName), {
							concurrency: 3,
						}),
					);
		return yield* searchPage(
			input,
			candidates.filter(
				(entry) => options.includeAlternateForms === true || entry.id < ALTERNATE_FORM_ID_START,
			),
			(entry) => toSearchItem(host, entry),
		);
	}),
);

export const details = defineProviderOperation("details", (input, host) => {
	if (!/^\d+$/.test(input.externalId)) {
		return Effect.fail(
			new PokeApiError({ message: "externalId must be a numeric PokeAPI Pokémon ID (e.g. '25')" }),
		);
	}
	return loadPokemon(host, input.externalId).pipe(
		Effect.flatMap((pokemon) => {
			const name = stringValue(pokemon["name"]);
			if (!name) {
				return Effect.fail(
					new PokeApiError({ message: "PokeAPI Pokémon payload is missing name" }),
				);
			}
			const imageUrl = artworkUrl(pokemon);
			return Effect.succeed({
				name: titleCase(name),
				properties: {
					height: integerValue(pokemon["height"]),
					weight: integerValue(pokemon["weight"]),
					pokedexNumber: integerValue(pokemon["id"]),
					sourceUrl: `${API_BASE_URL}/pokemon/${name}`,
					baseExperience: integerValue(pokemon["base_experience"]),
					types: namesFrom(pokemon["types"], "type").map(titleCase),
					abilities: namesFrom(pokemon["abilities"], "ability").map(titleCase),
					images: imageUrl === null ? [] : [{ url: imageUrl, type: "remote" as const }],
				},
			});
		}),
	);
});
