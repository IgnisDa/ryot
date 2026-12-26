import { Schema } from "@ryot-io/plugin-kit/effect";

const TrailerSchema = Schema.Struct({
	youtubeId: Schema.String,
	name: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const TrailerListSchema = Schema.NullOr(Schema.Array(Schema.NullOr(TrailerSchema)));

export type TrailerList = typeof TrailerListSchema.Type;
