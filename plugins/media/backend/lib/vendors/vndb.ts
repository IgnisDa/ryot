import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-app/plugin-backend-sdk/wire";
import { DateTime, Option } from "@ryot-app/plugin-kit/effect";

import type { UnknownRecord } from "../records";
import { fetchVendorJson } from "./http";

export type VndbHost = Pick<ScriptHost, "httpCall">;

const BASE_URL = "https://api.vndb.org/kana";

// VNDB partial dates are "YYYY-MM-DD", "YYYY-MM", or "YYYY".
export const extractYear = (value: unknown) => {
	const released = stringValue(value);
	if (!released) {
		return null;
	}
	const parsed = DateTime.make(released);
	if (Option.isNone(parsed)) {
		return null;
	}
	return DateTime.getPartUtc(parsed.value, "year");
};

export const extractDate = (value: unknown) => {
	const released = stringValue(value);
	if (!released || !/^\d{4}-\d{2}-\d{2}$/.test(released)) {
		return null;
	}
	return released;
};

export const vndbPost = (
	host: VndbHost,
	path: string,
	body: Readonly<UnknownRecord>,
	failureMessage: string,
) =>
	fetchVendorJson(host, "VNDB", failureMessage, "POST", `${BASE_URL}/${path}`, {
		idempotent: true,
		body: JSON.stringify(body),
		headers: { Accept: "application/json", "Content-Type": "application/json" },
	});

export const readResults = (payload: unknown) => {
	return asArray(asRecord(payload)?.["results"]);
};

export const readTotalItems = (payload: unknown) => {
	const count = numberValue(asRecord(payload)?.["count"]);
	return count === null ? 0 : Math.max(0, Math.trunc(count));
};

export const readNextPage = (payload: unknown, currentPage: number) =>
	asRecord(payload)?.["more"] === true ? currentPage + 1 : null;
