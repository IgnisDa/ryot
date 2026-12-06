import type { ProviderDetailsRelatedEntityGroup } from "@ryot-app/plugin-backend-sdk/provider";
import { asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { mediaGenre, mediaGenreProviderSlug } from "../../shared/media-genres";
import { MediaSandboxError } from "./failures";
import { stringValue } from "./records";

export const mediaGenreGroups = (
	slug: string,
	values: null | readonly string[],
): ProviderDetailsRelatedEntityGroup[] => {
	if (values === null) {
		return [];
	}
	const genres = new Map(
		values.flatMap((value) => {
			const genre = mediaGenre(value);
			return genre === null ? [] : [[genre.externalId, genre] as const];
		}),
	);
	return [
		{
			direction: "outgoing",
			synchronization: "authoritative",
			coverage: { status: "complete" as const },
			relationshipSchemaSlug: `${slug}-to-genre`,
			entities: [...genres.values()].map((genre) =>
				Object.assign(genre, { providerSlug: mediaGenreProviderSlug }),
			),
		},
	];
};

/** Absent genres are null; a non-array fails; each item yields at most one name, trimmed and deduplicated in order. */
export const collectGenreNames = Effect.fnUntraced(function* (
	label: string,
	values: unknown,
	nameOf: (value: unknown) => unknown,
) {
	if (values === undefined || values === null) {
		return null;
	}
	if (!Array.isArray(values)) {
		return yield* new MediaSandboxError({ message: `${label} must be an array` });
	}
	const names = new Set<string>();
	for (const value of values) {
		const name = stringValue(nameOf(value));
		if (name) {
			names.add(name);
		}
	}
	return [...names];
});

export const genreName = (value: unknown) => asRecord(value)?.["name"];
