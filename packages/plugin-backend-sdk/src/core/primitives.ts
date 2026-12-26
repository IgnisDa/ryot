import { Schema } from "@ryot-io/plugin-kit/effect";

export const nonEmptyString = Schema.String.pipe(Schema.check(Schema.isMinLength(1)));
