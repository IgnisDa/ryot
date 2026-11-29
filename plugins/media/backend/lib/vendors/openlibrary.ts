import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { asRecord } from "@ryot-app/plugin-backend-sdk/wire";

import { fetchVendorJson } from "./http";

export type OpenLibraryHost = Pick<ScriptHost, "httpCall">;

export const getKeySegment = (value: unknown) => {
	if (typeof value !== "string") {
		return "";
	}
	const segments = value.split("/").filter(Boolean);
	return segments.length > 0 ? (segments[segments.length - 1] ?? "") : "";
};

export const parseDescription = (value: unknown) => {
	if (typeof value === "string") {
		return value;
	}
	const record = asRecord(value);
	if (record && typeof record["value"] === "string") {
		return record["value"];
	}
	return null;
};

export const loadOpenLibraryJson = (host: OpenLibraryHost, url: string, errorPrefix: string) =>
	fetchVendorJson(host, "OpenLibrary", `${errorPrefix} request failed`, "GET", url);
