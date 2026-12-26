import { Schema } from "@ryot-io/plugin-kit/effect";

const VideoChapterSchema = Schema.Struct({
	name: Schema.String,
	startSeconds: Schema.Finite,
	url: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const VideoChapterListSchema = Schema.NullOr(Schema.Array(VideoChapterSchema));

export type VideoChapter = typeof VideoChapterSchema.Type;
