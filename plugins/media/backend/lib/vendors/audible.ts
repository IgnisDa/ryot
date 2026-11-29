import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { DateTime, Option } from "@ryot-app/plugin-backend-sdk/effect";

import { fetchVendorJson } from "./http";

export type AudibleHost = Pick<ScriptHost, "httpCall">;

export const audibleFetchJson = (
	host: AudibleHost,
	url: string,
	failureMessage: string,
	label: string,
) => fetchVendorJson(host, label, failureMessage, "GET", url);

export const parseReleaseYear = (releaseDate: unknown) => {
	if (typeof releaseDate !== "string" || !releaseDate.trim()) {
		return null;
	}
	const parsed = DateTime.make(releaseDate.trim());
	if (Option.isNone(parsed)) {
		return null;
	}
	return DateTime.getPartUtc(parsed.value, "year");
};

export const parseReleaseDate = (releaseDate: unknown) => {
	if (typeof releaseDate !== "string" || !releaseDate.trim()) {
		return null;
	}
	const parsed = DateTime.make(releaseDate.trim());
	if (Option.isNone(parsed)) {
		return null;
	}
	return DateTime.formatIsoDateUtc(parsed.value);
};
