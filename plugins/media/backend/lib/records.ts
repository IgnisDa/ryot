import { asArray, asRecord, integerValue, numberValue } from "@ryot-io/plugin-backend-sdk/wire";
import { isJsonObject, type JsonValue } from "@ryot-io/plugin-kit/schema";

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

/** A count providers report as zero when they do not know it. */
export const positiveNumber = (value: unknown) => {
	const parsed = numberValue(value);
	return parsed === null || parsed <= 0 ? null : parsed;
};

export const positiveInt = (value: unknown) => {
	const parsed = integerValue(value);
	return parsed !== null && parsed > 0 ? parsed : null;
};

export const scaledRating = (value: null | number, factor: number) =>
	value === null ? null : Math.round(value * factor * 100) / 100;

export const trimmedString = (value: unknown) => (typeof value === "string" ? value.trim() : "");
