import {
	type ExecutionMetadata,
	executionStartedAt,
	type ScriptHost,
} from "@ryot-io/plugin-backend-sdk/core";
import { httpCallJson } from "@ryot-io/plugin-backend-sdk/http";
import type {
	ProviderDetailsInput,
	ProviderResolveInput,
	ProviderSearchInput,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { compareCodeUnits } from "@ryot-io/plugin-kit/schema";
import type { EntityId, JsonValue } from "@ryot-io/plugin-kit/schema";

import { exerciseKindSchema } from "../../../../shared/exercise-kinds";
import { exerciseEquipmentCatalog, exerciseTargetCatalog } from "../../../../shared/taxonomy";
import type { LibraryLinks } from "../../../exercise-library";

type ExerciseSourceHost = Pick<ScriptHost, "httpCall" | "getCachedValue" | "setCachedValue">;

export class FitnessExerciseError extends Schema.TaggedError<
	FitnessExerciseError,
	{ readonly brand: unique symbol }
>()("FitnessExerciseError", { message: Schema.String }) {}

const exerciseImageSchema = Schema.Struct({ url: Schema.String, type: Schema.Literal("remote") });
type ExerciseImage = Schema.Schema.Type<typeof exerciseImageSchema>;

const exercisePropertiesSchema = Schema.Struct({
	level: Schema.String,
	kind: exerciseKindSchema,
	force: Schema.NullOr(Schema.String),
	mechanic: Schema.NullOr(Schema.String),
	images: Schema.Array(exerciseImageSchema),
	instructions: Schema.Array(Schema.String),
});

const normalizedExerciseSchema = Schema.Struct({
	name: Schema.String,
	externalId: Schema.String,
	searchText: Schema.String,
	properties: exercisePropertiesSchema,
	equipment: Schema.NullOr(Schema.String),
	primaryMuscles: Schema.Array(Schema.String),
	secondaryMuscles: Schema.Array(Schema.String),
});
type ExerciseProperties = Schema.Schema.Type<typeof exercisePropertiesSchema>;
type NormalizedExercise = Schema.Schema.Type<typeof normalizedExerciseSchema>;

const cachedExercisesMetadataSchema = Schema.Struct({
	version: Schema.String,
	chunkCount: Schema.Number.pipe(
		Schema.check(Schema.isInt()),
		Schema.check(Schema.isGreaterThan(0)),
	),
});
const exercisePayloadSchema = Schema.Array(Schema.Unknown);

type EnumResult = { ok: boolean; value: null | string };

const CACHE_TTL_SECONDS = 86400;
const CACHE_CHUNK_BYTE_LIMIT = 80000;
const CACHE_KEY = "free-exercise-db:normalized:v1";
const IMAGES_PREFIX_URL =
	"https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/exercises";
const EXERCISES_URL =
	"https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/dist/exercises.json";

const equipmentAliases: Record<string, string> = { "e-z curl bar": "ez_curl_bar" };

const validForce = new Set(["pull", "push", "static"]);
const validLevel = new Set(["expert", "beginner", "intermediate"]);
const validMechanic = new Set(["compound", "isolation"]);
const validMuscles = new Set<string>(exerciseTargetCatalog.map(({ externalId }) => externalId));
const validEquipment = new Set<string>(
	exerciseEquipmentCatalog.map(({ externalId }) => externalId),
);

const categoryToKind = (category: string) => {
	const lower = category.toLowerCase();
	if (lower === "cardio") {
		return "distance_and_duration";
	}
	if (lower === "stretching" || lower === "plyometrics") {
		return "duration";
	}
	if (
		lower === "strongman" ||
		lower === "olympic weightlifting" ||
		lower === "strength" ||
		lower === "powerlifting"
	) {
		return "reps_and_weight";
	}
	return null;
};

const normalizeSlugValue = (value: unknown) => {
	if (typeof value !== "string" || !value.trim()) {
		return null;
	}
	return value.trim().toLowerCase().replaceAll(/\s+/g, "_");
};

const normalizeEquipmentValue = (value: unknown): EnumResult => {
	if (typeof value !== "string" || !value.trim()) {
		return { ok: true, value: null };
	}

	const lower = value.trim().toLowerCase();
	const normalized = equipmentAliases[lower] ?? normalizeSlugValue(value);
	return normalized !== null && validEquipment.has(normalized)
		? { ok: true, value: normalized }
		: { ok: false, value: null };
};

const normalizeOptionalEnumValue = (value: unknown, validValues: Set<string>): EnumResult => {
	if (typeof value !== "string" || !value.trim()) {
		return { ok: true, value: null };
	}

	const normalized = normalizeSlugValue(value);
	return normalized !== null && validValues.has(normalized)
		? { ok: true, value: normalized }
		: { ok: false, value: null };
};

const normalizeRequiredEnumValue = (value: unknown, validValues: Set<string>) => {
	const normalized = normalizeSlugValue(value);
	return normalized !== null && validValues.has(normalized) ? normalized : null;
};

const normalizeMuscleArray = (value: unknown) => {
	if (!Array.isArray(value)) {
		return [];
	}

	const muscles: string[] = [];
	for (const muscle of value) {
		const normalized = normalizeSlugValue(muscle);
		if (normalized === null || !validMuscles.has(normalized)) {
			return null;
		}
		muscles.push(normalized);
	}
	return muscles;
};

const getInstructions = (value: unknown) => {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.every((instruction) => typeof instruction === "string")
		? value.filter((instruction): instruction is string => typeof instruction === "string")
		: null;
};

const getImages = (value: unknown): ExerciseImage[] => {
	if (!Array.isArray(value)) {
		return [];
	}

	return value
		.filter((path): path is string => typeof path === "string" && path.trim().length > 0)
		.map((path) => ({ type: "remote" as const, url: `${IMAGES_PREFIX_URL}/${path}` }));
};

const normalizeSearchText = (parts: ReadonlyArray<null | string | readonly string[]>) =>
	parts
		.filter((part): part is string | readonly string[] => part !== null)
		.flatMap((part) => (typeof part === "string" ? [part] : part))
		.join(" ")
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, " ")
		.replaceAll(/\s+/g, " ")
		.trim();

const normalizeExercise = (value: unknown): null | NormalizedExercise => {
	const exercise = asRecord(value);
	const category = typeof exercise?.["category"] === "string" ? exercise["category"] : "";
	const kind = categoryToKind(category);
	if (!kind) {
		return null;
	}

	const name = typeof exercise?.["name"] === "string" ? exercise["name"].trim() : "";
	if (!name) {
		return null;
	}

	const force = normalizeOptionalEnumValue(exercise?.["force"], validForce);
	const level = normalizeRequiredEnumValue(exercise?.["level"], validLevel);
	const mechanic = normalizeOptionalEnumValue(exercise?.["mechanic"], validMechanic);
	const equipment = normalizeEquipmentValue(exercise?.["equipment"]);
	if (!force.ok || !level || !mechanic.ok || !equipment.ok) {
		return null;
	}

	const primaryMuscles = normalizeMuscleArray(exercise?.["primaryMuscles"]);
	const secondaryMuscles = normalizeMuscleArray(exercise?.["secondaryMuscles"]);
	const instructions = getInstructions(exercise?.["instructions"]);
	if (!primaryMuscles || !secondaryMuscles || !instructions) {
		return null;
	}

	const images = getImages(exercise?.["images"]);
	const muscles = [...new Set([...primaryMuscles, ...secondaryMuscles])];
	const properties: ExerciseProperties = {
		kind,
		level,
		images,
		instructions,
		force: force.value,
		mechanic: mechanic.value,
	};

	return {
		name,
		properties,
		externalId: name,
		equipment: equipment.value,
		primaryMuscles: [...new Set(primaryMuscles)],
		secondaryMuscles: [...new Set(secondaryMuscles)].filter(
			(muscle) => !primaryMuscles.includes(muscle),
		),
		searchText: normalizeSearchText([
			name,
			kind,
			level,
			category,
			force.value,
			mechanic.value,
			equipment.value,
			muscles,
			instructions,
		]),
	};
};

const reviveExercise = (value: unknown): null | NormalizedExercise => {
	const decoded = Schema.decodeUnknownResult(normalizedExerciseSchema)(value);
	if (decoded._tag === "Failure") {
		return null;
	}
	return decoded.success;
};

const writeCachedValue = (host: ExerciseSourceHost, key: string, value: JsonValue) =>
	host.setCachedValue(key, value, CACHE_TTL_SECONDS).pipe(Effect.asVoid);

const readCachedExercises = (host: ExerciseSourceHost) =>
	Effect.gen(function* () {
		const metadataValue = yield* host.getCachedValue(CACHE_KEY);
		const metadata = Schema.decodeUnknownResult(cachedExercisesMetadataSchema)(metadataValue);
		if (metadata._tag === "Failure") {
			return null;
		}

		const rows: NormalizedExercise[] = [];
		for (let index = 0; index < metadata.success.chunkCount; index += 1) {
			const chunkValue = yield* host.getCachedValue(
				`${CACHE_KEY}:${metadata.success.version}:chunk:${index}`,
			);
			if (!Array.isArray(chunkValue)) {
				return null;
			}
			for (const entry of chunkValue) {
				const revived = reviveExercise(entry);
				if (!revived) {
					return null;
				}
				rows.push(revived);
			}
		}
		return rows;
	});

const byteLength = (value: string) => new TextEncoder().encode(value).byteLength;

const chunkExercises = (rows: readonly NormalizedExercise[]) => {
	const chunks: NormalizedExercise[][] = [];
	let currentChunk: NormalizedExercise[] = [];

	for (const row of rows) {
		const nextChunk = [...currentChunk, row];
		const nextBytes = byteLength(JSON.stringify(nextChunk));
		if (currentChunk.length > 0 && nextBytes > CACHE_CHUNK_BYTE_LIMIT) {
			chunks.push(currentChunk);
			currentChunk = [row];
			continue;
		}
		if (nextBytes > CACHE_CHUNK_BYTE_LIMIT) {
			throw new FitnessExerciseError({ message: `Exercise cache row is too large: ${row.name}` });
		}
		currentChunk = nextChunk;
	}

	if (currentChunk.length > 0) {
		chunks.push(currentChunk);
	}
	return chunks;
};

const writeCachedExercises = (
	host: ExerciseSourceHost,
	rows: readonly NormalizedExercise[],
	execution: ExecutionMetadata,
) =>
	Effect.gen(function* () {
		const version = yield* executionStartedAt(execution);
		const chunks = yield* Effect.try({
			try: () => chunkExercises(rows),
			catch: (error) =>
				error instanceof FitnessExerciseError
					? error
					: new FitnessExerciseError({ message: "Failed to chunk exercise cache" }),
		});
		for (const [index, chunk] of chunks.entries()) {
			yield* writeCachedValue(host, `${CACHE_KEY}:${version}:chunk:${index}`, chunk);
		}
		yield* writeCachedValue(host, CACHE_KEY, { version, chunkCount: chunks.length });
	});

export const loadExercises = (host: ExerciseSourceHost, execution: ExecutionMetadata) =>
	Effect.gen(function* () {
		const cached = yield* readCachedExercises(host);
		if (cached) {
			return cached;
		}

		const payload = yield* httpCallJson(host, "Exercise database", "GET", EXERCISES_URL);
		const exercises = yield* Schema.decodeUnknownEffect(exercisePayloadSchema)(payload).pipe(
			Effect.mapError(
				() =>
					new FitnessExerciseError({ message: "Exercise database returned an unexpected payload" }),
			),
		);
		const rows = exercises
			.map(normalizeExercise)
			.filter((exercise): exercise is NormalizedExercise => exercise !== null)
			.sort((left, right) => compareCodeUnits(left.externalId, right.externalId));
		yield* writeCachedExercises(host, rows, execution);
		return rows;
	});

/**
 * What each muscle and equipment item is linked from, for the exercises the server has. A muscle or item
 * the server lacks is left out.
 */
export const exerciseLinks = (
	exercises: readonly NormalizedExercise[],
	ids: Readonly<Record<"targets" | "equipment" | "exercises", ReadonlyMap<string, EntityId>>>,
): readonly LibraryLinks[] => {
	const known = exercises.flatMap((exercise) => {
		const sourceId = ids.exercises.get(exercise.externalId);
		return sourceId === undefined ? [] : [{ exercise, sourceId }];
	});
	return [
		...[...ids.targets].map(([muscle, targetId]) => ({
			targetId,
			relationshipSchemaSlug: "exercise-targets",
			links: known.flatMap(({ exercise, sourceId }) => {
				if (exercise.primaryMuscles.includes(muscle)) {
					return [{ sourceId, properties: { role: "primary" } }];
				}
				return exercise.secondaryMuscles.includes(muscle)
					? [{ sourceId, properties: { role: "secondary" } }]
					: [];
			}),
		})),
		...[...ids.equipment].map(([equipment, targetId]) => ({
			targetId,
			relationshipSchemaSlug: "exercise-uses-equipment",
			links: known.flatMap(({ exercise, sourceId }) =>
				exercise.equipment === equipment ? [{ sourceId, properties: {} }] : [],
			),
		})),
	];
};

const scoreExercise = (row: NormalizedExercise, query: string, tokens: readonly string[]) => {
	if (!query) {
		return 0;
	}

	const name = row.name.toLowerCase();
	let score = 0;
	if (name === query) {
		score += 100;
	}
	if (name.startsWith(query)) {
		score += 50;
	}
	if (name.includes(query)) {
		score += 25;
	}
	for (const token of tokens) {
		if (name.includes(token)) {
			score += 5;
		} else if (row.searchText.includes(token)) {
			score += 1;
		}
	}
	return score;
};

const matchesExercise = (row: NormalizedExercise, query: string, tokens: readonly string[]) => {
	if (!query) {
		return true;
	}
	if (row.searchText.includes(query)) {
		return true;
	}
	return tokens.every((token) => row.searchText.includes(token));
};

export const searchExercises = (
	input: ProviderSearchInput,
	host: ExerciseSourceHost,
	execution: ExecutionMetadata,
) => {
	const normalizedQuery = normalizeSearchText([input.query]);
	const tokens = normalizedQuery ? normalizedQuery.split(" ") : [];
	return Effect.gen(function* () {
		const rows = yield* loadExercises(host, execution);
		const matchedRows = rows
			.filter((row) => matchesExercise(row, normalizedQuery, tokens))
			.map((row) => ({ row, score: scoreExercise(row, normalizedQuery, tokens) }))
			.sort((left, right) => {
				if (left.score !== right.score) {
					return right.score - left.score;
				}
				return compareCodeUnits(left.row.externalId, right.row.externalId);
			})
			.map((match) => match.row);

		const totalItems = matchedRows.length;
		const pageStart = (input.page - 1) * input.pageSize;
		const pageRows = matchedRows.slice(pageStart, pageStart + input.pageSize);
		const items = pageRows.map((row) => {
			const image = row.properties.images[0];
			return Object.assign(
				{ title: row.name, externalId: row.externalId },
				image === undefined ? {} : { imageUrl: image.url },
			);
		});

		return {
			items,
			details: {
				totalItems,
				nextPage: pageStart + input.pageSize < totalItems ? input.page + 1 : null,
			},
		};
	});
};

export const getExerciseDetails = (
	input: ProviderDetailsInput,
	host: ExerciseSourceHost,
	execution: ExecutionMetadata,
) =>
	Effect.gen(function* () {
		const rows = yield* loadExercises(host, execution);
		const row = rows.find((exercise) => exercise.externalId === input.externalId);
		if (!row) {
			return yield* new FitnessExerciseError({
				message: `Exercise not found: ${input.externalId}`,
			});
		}
		return {
			name: row.name,
			properties: row.properties,
			relatedEntityGroups: [
				{
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "exercise-targets",
					entities: exerciseTargetCatalog
						.filter(
							({ externalId }) =>
								row.primaryMuscles.includes(externalId) ||
								row.secondaryMuscles.includes(externalId),
						)
						.map((target) =>
							Object.assign(target, {
								providerSlug: "exercise-target.fitness-catalog",
								relationshipProperties: {
									role: row.primaryMuscles.includes(target.externalId) ? "primary" : "secondary",
								},
							}),
						),
				},
				{
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "exercise-uses-equipment",
					entities: exerciseEquipmentCatalog
						.filter(({ externalId }) => externalId === row.equipment)
						.map((equipment) =>
							Object.assign(equipment, { providerSlug: "exercise-equipment.fitness-catalog" }),
						),
				},
			],
		};
	});

export const resolveExercise = (
	input: ProviderResolveInput,
	host: ExerciseSourceHost,
	execution: ExecutionMetadata,
) =>
	Effect.gen(function* () {
		if (input.identifierType !== "name") {
			return { externalId: null };
		}
		const normalizedName = normalizeSearchText([input.value]);
		const matches = (yield* loadExercises(host, execution)).filter(
			(exercise) => normalizeSearchText([exercise.name]) === normalizedName,
		);
		return { externalId: matches.length === 1 ? (matches[0]?.externalId ?? null) : null };
	});
