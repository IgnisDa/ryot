import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import type { ProviderSearchInput } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";

const INDEX_LIMIT = 10_000;
export const API_BASE_URL = "https://pokeapi.co/api/v2";

export type PokeApiHost = Pick<ScriptHost, "httpCall">;
export type PokeApiEntry = { readonly id: number; readonly name: string };

export class PokeApiError extends Schema.TaggedError<
	PokeApiError,
	{ readonly brand: unique symbol }
>()("PokeApiError", { message: Schema.String }) {}

export const stringValue = (value: unknown) =>
	typeof value === "string" && value.trim() ? value.trim() : null;

export const integerValue = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;

export const namedValue = (value: unknown) => stringValue(asRecord(value)?.["name"]);

export const titleCase = (value: string) =>
	value
		.split("-")
		.map((word) => (word ? `${word.charAt(0).toUpperCase()}${word.slice(1)}` : word))
		.join(" ");

export const loadJson = (host: PokeApiHost, url: string) =>
	host
		.httpCall("GET", url)
		.pipe(
			Effect.flatMap((response) =>
				Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(response.body).pipe(
					Effect.mapError(
						() => new PokeApiError({ message: `PokeAPI returned invalid JSON: ${url}` }),
					),
				),
			),
		);

const toEntry = (value: unknown): null | PokeApiEntry => {
	const record = asRecord(value);
	const url = stringValue(record?.["url"]);
	const name = stringValue(record?.["name"]);
	if (!url || !name) {
		return null;
	}
	const segments = url.split("/").filter(Boolean);
	const id = Number(segments[segments.length - 1]);
	return Number.isInteger(id) ? { id, name } : null;
};

export const toEntries = (value: unknown) =>
	asArray(value).flatMap((item) => {
		const entry = toEntry(item);
		return entry ? [entry] : [];
	});

export const intersectEntries = (groups: ReadonlyArray<ReadonlyArray<PokeApiEntry>>) => {
	const [first, ...rest] = groups;
	if (!first) {
		return [];
	}
	return rest.reduce<ReadonlyArray<PokeApiEntry>>((accumulator, group) => {
		const ids = new Set(group.map((entry) => entry.id));
		return accumulator.filter((entry) => ids.has(entry.id));
	}, first);
};

/** Every entry of a PokeAPI `resource` index. */
export const loadIndexEntries = (host: PokeApiHost, resource: "move" | "pokemon") =>
	loadJson(host, `${API_BASE_URL}/${resource}?limit=${INDEX_LIMIT}&offset=0`).pipe(
		Effect.map((payload) => toEntries(asRecord(payload)?.["results"])),
	);

/** One PokeAPI `resource` record; `label` names it when PokeAPI returns none. */
export const loadResource = (
	host: PokeApiHost,
	resource: "move" | "pokemon",
	label: string,
	externalId: string,
) =>
	loadJson(host, `${API_BASE_URL}/${resource}/${encodeURIComponent(externalId)}`).pipe(
		Effect.flatMap((payload) => {
			const record = asRecord(payload);
			return record
				? Effect.succeed(record)
				: Effect.fail(
						new PokeApiError({ message: `PokeAPI returned no ${label} for '${externalId}'` }),
					);
		}),
	);

/** The search page of `candidates` whose names contain the query, in ID order, read by `toItem`. */
export const searchPage = <Item, Failure, Requirements>(
	input: ProviderSearchInput,
	candidates: ReadonlyArray<PokeApiEntry>,
	toItem: (entry: PokeApiEntry) => Effect.Effect<Item, Failure, Requirements>,
) =>
	Effect.gen(function* () {
		const query = input.query.trim().toLowerCase();
		const matches = candidates
			.filter((entry) => query.length === 0 || entry.name.includes(query))
			.sort((left, right) => left.id - right.id);
		const offset = (input.page - 1) * input.pageSize;
		const pageEntries = matches.slice(offset, offset + input.pageSize);
		const items = yield* Effect.forEach(pageEntries, toItem, { concurrency: 5 });
		return {
			items,
			details: {
				totalItems: matches.length,
				nextPage: offset + pageEntries.length < matches.length ? input.page + 1 : null,
			},
		};
	});
