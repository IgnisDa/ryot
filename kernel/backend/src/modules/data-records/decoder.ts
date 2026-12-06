import {
	DataEntityRecord,
	DataEventRecord,
	DataRelationshipRecord,
} from "@ryot-app/contract/modules/data-records/records";
import { DataJsonDocument } from "@ryot-app/contract/modules/imports/data-json";
import { utf8ByteLength } from "@ryot-app/ts-utils/bytes";
import { Effect, Schema, SchemaParser } from "effect";

export const maximumDocumentBytes = 32 * 1024 * 1024;

export class DataRecordsDecodeError extends Schema.TaggedError<
	DataRecordsDecodeError,
	{ readonly brand: unique symbol }
>()("DataRecordsDecodeError", { message: Schema.String }) {}

export const decodeDataEntityRecord = SchemaParser.decodeUnknownEffect(DataEntityRecord);
export const decodeDataRelationshipRecord =
	SchemaParser.decodeUnknownEffect(DataRelationshipRecord);
export const decodeDataEventRecord = SchemaParser.decodeUnknownEffect(DataEventRecord);

export const decodeDataJsonDocument = Effect.fn(function* (rawBody: string) {
	if (utf8ByteLength(rawBody) > maximumDocumentBytes) {
		return yield* new DataRecordsDecodeError({ message: "Data document exceeds the size limit" });
	}
	return yield* Schema.decodeEffect(Schema.fromJsonString(DataJsonDocument))(rawBody).pipe(
		Effect.mapError((cause) => new DataRecordsDecodeError({ message: cause.message })),
	);
});
