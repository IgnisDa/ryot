import { asArray, asRecord, integerValue } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { isJsonObject, type JsonValue } from "@ryot-app/plugin-kit/schema";

import { MediaSandboxError } from "./failures";

export type UnknownRecord = Record<string, unknown>;

export const jsonObject = (value: JsonValue) => (isJsonObject(value) ? value : null);

export const eventTimestamp = (value: string) => {
	const timestamp = Date.parse(value);
	return Number.isFinite(timestamp) ? timestamp : 0;
};

export const recordsValue = (value: unknown) =>
	asArray(value).flatMap((item) => {
		const record = asRecord(item);
		return record ? [record] : [];
	});

export const positiveInt = (value: unknown) => {
	const parsed = integerValue(value);
	return parsed !== null && parsed > 0 ? parsed : null;
};

export const scaledRating = (value: null | number, factor: number) =>
	value === null ? null : Math.round(value * factor * 100) / 100;

export const trimmedString = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export const decodeJsonResponse = (responseBody: string, label: string) =>
	Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(responseBody).pipe(
		Effect.mapError(() => new MediaSandboxError({ message: `${label} returned invalid JSON` })),
	);
