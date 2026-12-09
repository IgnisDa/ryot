import { DateTime, Schema, SchemaGetter } from "effect";

export const IsoDateString = Schema.DateTimeUtcFromString.pipe(
	Schema.decodeTo(Schema.String, {
		decode: SchemaGetter.transform(DateTime.formatIso),
		encode: SchemaGetter.transform(DateTime.makeUnsafe),
	}),
);

/** The `ownership` RyotQL reads for entities, relationships and events. */
export const RowOwnership = Schema.Literals(["global", "own", "user"]);
export type RowOwnership = typeof RowOwnership.Type;
