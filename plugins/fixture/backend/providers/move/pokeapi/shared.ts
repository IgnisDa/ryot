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
	namedValue,
	type PokeApiEntry,
	PokeApiError,
	type PokeApiHost,
	searchPage,
	stringValue,
	titleCase,
	toEntries,
} from "../../../lib/vendors/pokeapi";

const searchOptionsSchema = strictStruct({
	generation: Schema.optional(Schema.String),
	damageClass: Schema.optional(Schema.String),
	typeNames: Schema.optional(Schema.Array(Schema.String)),
});

const loadMovesAt = (host: PokeApiHost, path: string) =>
	loadJson(host, `${API_BASE_URL}/${path}`).pipe(
		Effect.map((payload) => toEntries(asRecord(payload)?.["moves"])),
	);

const unionEntries = (groups: ReadonlyArray<ReadonlyArray<PokeApiEntry>>) => {
	const byId = new Map<number, PokeApiEntry>();
	for (const group of groups) {
		for (const entry of group) {
			byId.set(entry.id, entry);
		}
	}
	return [...byId.values()];
};

const loadMove = (host: PokeApiHost, externalId: string) =>
	loadResource(host, "move", "move", externalId);

const englishEffect = (move: Record<string, unknown>) =>
	asArray(move["effect_entries"])
		.map((item: unknown) => asRecord(item))
		.filter((record) => namedValue(record?.["language"]) === "en")
		.flatMap((record) => {
			const value = stringValue(record?.["short_effect"]);
			return value ? [value] : [];
		})[0] ?? null;

const toSearchItem = (host: PokeApiHost, entry: PokeApiEntry) =>
	loadMove(host, String(entry.id)).pipe(
		Effect.map((move) => {
			const power = integerValue(move["power"]);
			const typeName = namedValue(move["type"]);
			const damageClass = namedValue(move["damage_class"]);
			const facts = [
				typeName === null ? null : titleCase(typeName),
				damageClass === null ? null : titleCase(damageClass),
				power === null ? null : `Power ${power}`,
			].flatMap((value) => (value === null ? [] : [value]));
			return {
				title: titleCase(entry.name),
				externalId: String(entry.id),
				metadata:
					facts.length === 0
						? ([`#${entry.id}`] as const)
						: ([`#${entry.id}`, facts.join(", ")] as const),
			};
		}),
	);

export const search = defineProviderOperation("search", (input, host) =>
	Effect.gen(function* () {
		const options = yield* Schema.decodeEffect(searchOptionsSchema)(input.options ?? {});
		const typeNames = options.typeNames ?? [];
		const paths = [
			options.generation === undefined
				? null
				: `generation/${encodeURIComponent(options.generation)}`,
			options.damageClass === undefined
				? null
				: `move-damage-class/${encodeURIComponent(options.damageClass)}`,
		].flatMap((path) => (path === null ? [] : [path]));
		const typed =
			typeNames.length === 0
				? []
				: [
						unionEntries(
							yield* Effect.forEach(
								typeNames,
								(typeName) => loadMovesAt(host, `type/${encodeURIComponent(typeName)}`),
								{ concurrency: 3 },
							),
						),
					];
		const filtered = [
			...typed,
			...(yield* Effect.forEach(paths, (path) => loadMovesAt(host, path), { concurrency: 2 })),
		];
		const candidates =
			filtered.length === 0 ? yield* loadIndexEntries(host, "move") : intersectEntries(filtered);
		return yield* searchPage(input, candidates, (entry) => toSearchItem(host, entry));
	}),
);

export const details = defineProviderOperation("details", (input, host) => {
	if (!/^\d+$/.test(input.externalId)) {
		return Effect.fail(
			new PokeApiError({ message: "externalId must be a numeric PokeAPI move ID (e.g. '85')" }),
		);
	}
	return loadMove(host, input.externalId).pipe(
		Effect.flatMap((move) => {
			const name = stringValue(move["name"]);
			if (!name) {
				return Effect.fail(new PokeApiError({ message: "PokeAPI move payload is missing name" }));
			}
			const target = namedValue(move["target"]);
			const typeName = namedValue(move["type"]);
			const generation = namedValue(move["generation"]);
			const damageClass = namedValue(move["damage_class"]);
			return Effect.succeed({
				name: titleCase(name),
				properties: {
					effect: englishEffect(move),
					pp: integerValue(move["pp"]),
					power: integerValue(move["power"]),
					accuracy: integerValue(move["accuracy"]),
					priority: integerValue(move["priority"]),
					sourceUrl: `${API_BASE_URL}/move/${name}`,
					target: target === null ? null : titleCase(target),
					type: typeName === null ? null : titleCase(typeName),
					generation: generation === null ? null : titleCase(generation),
					damageClass: damageClass === null ? null : titleCase(damageClass),
				},
			});
		}),
	);
});
