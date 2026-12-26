import { Schema } from "@ryot-io/plugin-kit/effect";

const EpisodeNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** The TMDB movie or episode recognized on a streaming website. */
export const StreamingSubject = Schema.Union([
	Schema.Struct({ lot: Schema.Literal("movie"), identifier: Schema.NonEmptyString }),
	Schema.Struct({
		season: EpisodeNumber,
		episode: EpisodeNumber,
		lot: Schema.Literal("show"),
		identifier: Schema.NonEmptyString,
	}),
]);

export type StreamingSubject = typeof StreamingSubject.Type;
