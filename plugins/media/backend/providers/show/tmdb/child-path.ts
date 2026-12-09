import { asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";

const nonNegativeInteger = (value: unknown) =>
	typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

export const tmdbShowChildPath = Effect.fnUntraced(function* (input: {
	readonly properties: unknown;
	readonly entitySchemaSlug: string;
}) {
	const properties = asRecord(input.properties);
	if (!properties) {
		return yield* new MediaSandboxError({
			message: "properties must be an object for a TMDB show child",
		});
	}
	const seasonNumber = nonNegativeInteger(properties["seasonNumber"]);
	if (seasonNumber === null) {
		return yield* new MediaSandboxError({
			message: "seasonNumber is required for a TMDB show child",
		});
	}
	const parentShowId = yield* numericExternalId(
		stringValue(properties["parentShowExternalId"]),
		"TMDB show",
		"parentShowExternalId",
	);
	const seasonPath = `/tv/${parentShowId}/season/${seasonNumber}`;
	if (input.entitySchemaSlug === "show-season") {
		return seasonPath;
	}
	if (input.entitySchemaSlug === "show-episode") {
		const episodeNumber = nonNegativeInteger(properties["episodeNumber"]);
		if (episodeNumber === null) {
			return yield* new MediaSandboxError({
				message: "episodeNumber is required for a TMDB show episode",
			});
		}
		return `${seasonPath}/episode/${episodeNumber}`;
	}
	return yield* new MediaSandboxError({
		message: "TMDB show children are only show-season and show-episode",
	});
});
