import { Schema } from "@ryot-io/plugin-kit/effect";

export const recordObservationsInput = Schema.Struct({ artifactHandle: Schema.String });
export const recordObservationsResult = Schema.Struct({
	chunkHandles: Schema.Array(Schema.String),
});
