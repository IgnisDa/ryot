import { Schema } from "@ryot-io/plugin-kit/effect";
import { IsoTimestamp } from "@ryot-io/plugin-kit/schema";

export const LogItemInput = Schema.Struct({
	loggedAt: IsoTimestamp,
	itemId: Schema.NonEmptyString,
});

export const LogItemOutput = Schema.Struct({ itemId: Schema.String });
