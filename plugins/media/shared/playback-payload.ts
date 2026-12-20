import { Schema } from "@ryot-io/plugin-kit/effect";

const EpisodeCoordinate = Schema.optionalKey(Schema.NullOr(Schema.Finite));

export const PlaybackPayload = Schema.Struct({
	progress: Schema.Finite,
	show_season_number: EpisodeCoordinate,
	show_episode_number: EpisodeCoordinate,
	url: Schema.optionalKey(Schema.String),
	lot: Schema.Literals(["movie", "show"]),
	identifier: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))),
});

export type PlaybackPayload = typeof PlaybackPayload.Type;
