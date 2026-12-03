import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { type ProviderSearchInput, searchPageDetails } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { MediaSandboxError } from "../failures";
import { normalizePlainDescription } from "../plain-description";
import { numberValue, stringValue, type UnknownRecord } from "../records";
import { normalizeRichDescription } from "../rich-description";
import { fetchVendorJson } from "./http";

export type GiantBombHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

export const BASE_URL = "https://www.giantbomb.com/api";
export const GUID_PATTERN = /^\d+-\d+$/;

export const getApiKey = (host: GiantBombHost) =>
	host.getPluginConfig({ required: ["giantBombApiKey"] }).pipe(
		Effect.mapBoth({
			onSuccess: ({ giantBombApiKey }) => giantBombApiKey,
			onFailure: (error) => ({
				...error,
				message: error.message || "Failed to retrieve GiantBomb API key",
			}),
		}),
		Effect.flatMap((value) => {
			const apiKey = stringValue(value);
			if (!apiKey) {
				return Effect.fail(
					new MediaSandboxError({
						message:
							"GiantBomb API key is not configured. Set giantBombApiKey in the plugin configuration.",
					}),
				);
			}
			return Effect.succeed(apiKey);
		}),
	);

export const giantBombRequest = (
	host: GiantBombHost,
	path: string,
	params: Readonly<Record<string, string>>,
	failureMessage: string,
) =>
	getApiKey(host).pipe(
		Effect.flatMap((apiKey) => {
			const search = new URLSearchParams({ format: "json", api_key: apiKey, ...params });
			const url = `${BASE_URL}/${path}?${search.toString()}`;
			return fetchVendorJson(host, "GiantBomb", failureMessage, "GET", url, {
				headers: { Accept: "application/json" },
			}).pipe(
				Effect.flatMap((response) => {
					const payload = asRecord(response);
					const errorValue = payload?.["error"];
					return typeof errorValue === "string" && errorValue && errorValue !== "OK"
						? Effect.fail(new MediaSandboxError({ message: `GiantBomb API error: ${errorValue}` }))
						: Effect.succeed(payload);
				}),
			);
		}),
	);

export const getPrioritizedImage = (image: unknown) => {
	const record = asRecord(image);
	if (!record) {
		return null;
	}
	const candidateKeys = [
		"original_url",
		"super_url",
		"medium_url",
		"screen_large_url",
		"screen_url",
		"small_url",
		"thumb_url",
		"icon_url",
		"tiny_url",
	];
	for (const key of candidateKeys) {
		const candidate = stringValue(record[key]);
		if (candidate) {
			return candidate;
		}
	}
	return null;
};

export const extractYear = (dateStr: unknown) => {
	if (typeof dateStr !== "string" || !dateStr.trim()) {
		return null;
	}
	const match = /^(\d{4})/.exec(dateStr);
	const year = match ? Number.parseInt(match[1] ?? "", 10) : Number.NaN;
	return Number.isFinite(year) ? year : null;
};

export const combineDescription = Effect.fn("combineDescription")(function* (
	deck: unknown,
	description: unknown,
) {
	const plain = normalizePlainDescription(deck);
	const rich = yield* normalizeRichDescription(description, "https://www.giantbomb.com");
	const parts = [plain, rich].filter((part) => part !== null);
	return parts.length > 0 ? parts.join("\n\n") : null;
});

export const extractGiantBombGuid = (apiDetailUrl: unknown) => {
	const value = stringValue(apiDetailUrl);
	if (!value) {
		return null;
	}
	const parts = value.split("/").filter((part) => part.trim());
	const guid = parts.at(-1);
	return typeof guid === "string" && guid.trim() ? guid.trim() : null;
};

export const collectNames = (items: unknown) => {
	if (!Array.isArray(items)) {
		return [];
	}
	return items.flatMap((item) => {
		const name = stringValue(asRecord(item)?.["name"]);
		return name ? [name] : [];
	});
};

export const readTotalItems = (payload: null | UnknownRecord) => {
	const total = numberValue(payload?.["number_of_total_results"]);
	return total === null ? 0 : Math.max(0, Math.trunc(total));
};

export const readResults = (payload: null | UnknownRecord) => {
	return asArray(payload?.["results"]);
};

/** Searches Giant Bomb `resources`; `item` reads each result into search items. */
export const searchGiantBomb = <Item>(
	host: GiantBombHost,
	input: ProviderSearchInput,
	resources: string,
	failureMessage: string,
	item: (record: null | UnknownRecord) => ReadonlyArray<Item>,
) =>
	giantBombRequest(
		host,
		"search/",
		{
			resources,
			query: input.query,
			limit: String(input.pageSize),
			offset: String((input.page - 1) * input.pageSize),
		},
		failureMessage,
	).pipe(
		Effect.map((payload) => {
			const items = readResults(payload).flatMap((result) => item(asRecord(result)));
			return { items, details: searchPageDetails(input, readTotalItems(payload)) };
		}),
	);

/** A search item of a result's GUID, name, image and `year`; none without a GUID or name. */
export const giantBombSearchItem = (record: null | UnknownRecord, year: null | number) => {
	const externalId = stringValue(record?.["guid"]);
	const name = stringValue(record?.["name"]);
	if (!externalId || !name) {
		return [];
	}
	const image = getPrioritizedImage(record?.["image"]);
	return [
		{
			externalId,
			title: name,
			...(image === null ? {} : { imageUrl: image }),
			...(year === null ? {} : { metadata: [year] as const }),
		},
	];
};
