import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { asRecord, numberValue, stringValue } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";
import type { JsonValue } from "@ryot-app/plugin-kit/schema";

import type { UnknownRecord } from "../records";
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
		{
			idempotent: true,
			body: JSON.stringify(body),
			headers: { "Content-Type": "application/json" },
		},
	);

export const searchTotalItems = (payload: null | UnknownRecord) => {
	const totalValue = numberValue(payload?.["total_hits"]);
	return totalValue === null ? 0 : Math.max(0, Math.trunc(totalValue));
};

export const imageUrlValue = (image: unknown) =>
	stringValue(asRecord(asRecord(image)?.["url"])?.["original"]);
