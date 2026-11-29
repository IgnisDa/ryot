import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import type { JsonValue } from "@ryot-app/plugin-backend-sdk/wire";

import { numberValue, stringValue, type UnknownRecord } from "../records";
import { fetchVendorJson } from "./http";

export type MangaUpdatesHost = Pick<ScriptHost, "httpCall">;

const MANGA_UPDATES_API_BASE_URL = "https://api.mangaupdates.com/v1";

export const mangaUpdatesGet = (host: MangaUpdatesHost, path: string, label: string) =>
	fetchVendorJson(
		host,
		"MangaUpdates",
		`MangaUpdates ${label} request failed`,
		"GET",
		`${MANGA_UPDATES_API_BASE_URL}${path}`,
	);

export const mangaUpdatesGetOptional = (host: MangaUpdatesHost, path: string) =>
	host.httpCall("GET", `${MANGA_UPDATES_API_BASE_URL}${path}`).pipe(
		Effect.map((response) => {
			try {
				const value: unknown = JSON.parse(response.body);
				return value;
			} catch {
				return null;
			}
		}),
		Effect.orElseSucceed(() => null),
	);

export const mangaUpdatesPost = (
	host: MangaUpdatesHost,
	path: string,
	body: JsonValue,
	label: string,
) =>
	fetchVendorJson(
		host,
		"MangaUpdates",
		`MangaUpdates ${label} request failed`,
		"POST",
		`${MANGA_UPDATES_API_BASE_URL}${path}`,
		{ body: JSON.stringify(body), headers: { "Content-Type": "application/json" } },
	);

export const searchTotalItems = (payload: null | UnknownRecord) => {
	const totalValue = numberValue(payload?.["total_hits"]);
	return totalValue === null ? 0 : Math.max(0, Math.trunc(totalValue));
};

export const imageUrlValue = (image: unknown) =>
	stringValue(asRecord(asRecord(image)?.["url"])?.["original"]);
