import { DataJsonDocument } from "@ryot-app/contract/modules/imports/data-json";
import { Effect, Schema } from "effect";

export const maximumDocumentBytes = 32 * 1024 * 1024;

export class DataRecordsDecodeError extends Schema.TaggedError<
	DataRecordsDecodeError,
	{ readonly brand: unique symbol }
>()("DataRecordsDecodeError", { message: Schema.String }) {}

export const decodeDataJsonDocument = Effect.fn(function* (rawBody: string) {
	if (new TextEncoder().encode(rawBody).byteLength > maximumDocumentBytes) {
		return yield* new DataRecordsDecodeError({ message: "Data document exceeds the size limit" });
	}
	return yield* Schema.decodeEffect(Schema.fromJsonString(DataJsonDocument))(rawBody).pipe(
		Effect.mapError((cause) => new DataRecordsDecodeError({ message: cause.message })),
	);
});
