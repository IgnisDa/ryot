import { Effect, Schema } from "effect";

import { openValue, sealValue } from "~/server/sealed-value.server";

const Notice = Schema.fromJsonString(
	Schema.Struct({ key: Schema.String, kind: Schema.Literal("self_hosted") }),
);

export const sealNotice = (details: typeof Notice.Type) =>
	Schema.encodeEffect(Notice)(details).pipe(Effect.flatMap(sealValue));
export const openNotice = (notice: string) =>
	openValue(notice).pipe(Effect.flatMap(Schema.decodeEffect(Notice)));
