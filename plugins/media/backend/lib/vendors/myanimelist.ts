import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import type {
	ProviderDetailsInput,
	ProviderDetailsRelatedEntity,
	ProviderSearchInput,
} from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { DateTime, Effect, Option } from "@ryot-app/plugin-kit/effect";

import { MediaSandboxError } from "../failures";
import { getUserAllowNsfw } from "../host";
import { mediaGenreGroups } from "../media-genres";
import { normalizePlainDescription } from "../plain-description";
import { numberValue, scaledRating, stringValue, type UnknownRecord } from "../records";
import { toTitleCase } from "../title-case-delimiters";
import { fetchVendorJson } from "./http";

export type MyAnimeListHost = Pick<ScriptHost, "httpCall" | "getPluginConfig" | "getUserSettings">;

const MAL_API_BASE_URL = "https://api.myanimelist.net/v2";

export const getMalClientId = (host: MyAnimeListHost) =>
	host.getPluginConfig({ required: ["malClientId"] }).pipe(
		Effect.mapBoth({
			onSuccess: ({ malClientId }) => malClientId,
			onFailure: (error) => ({
				...error,
				message: error.message || "Could not load MyAnimeList client ID",
			}),
		}),
		Effect.flatMap((value) => {
			const clientId = typeof value === "string" ? value.trim() : "";
			if (!clientId) {
				return Effect.fail(new MediaSandboxError({ message: "malClientId is not configured" }));
			}
			return Effect.succeed(clientId);
		}),
	);

export const malGet = (
	host: MyAnimeListHost,
	clientId: string,
	path: string,
	params: URLSearchParams,
	label: string,
) =>
	fetchVendorJson(
		host,
		"MyAnimeList",
		`MyAnimeList ${label} request failed`,
		"GET",
		`${MAL_API_BASE_URL}${path}?${params.toString()}`,
		{ headers: { "X-MAL-CLIENT-ID": clientId } },
	);

export const parsePublishYear = (startDate: unknown) => {
	const value = stringValue(startDate);
	if (!value) {
		return null;
	}
	const parsed = DateTime.make(value);
	if (Option.isNone(parsed)) {
		return null;
	}
	return DateTime.getPartUtc(parsed.value, "year");
};

export const parsePublishDate = (startDate: unknown) => {
	const value = stringValue(startDate);
	return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
};

export const parseIsNsfw = (nsfw: unknown) => {
	const value = stringValue(nsfw);
	return value === null ? null : value.toLowerCase() !== "white";
};

export const pickImage = (mainPicture: unknown) => {
	const record = asRecord(mainPicture);
	if (!record) {
		return null;
	}
	return stringValue(record["large"]) ?? stringValue(record["medium"]);
};

export const collectImages = (mainPicture: unknown) => {
	const record = asRecord(mainPicture);
	if (!record) {
		return [];
	}
	const urls = new Set<string>();
	for (const candidate of [record["large"], record["medium"]]) {
		const url = stringValue(candidate);
		if (url) {
			urls.add(url);
		}
	}
	return [...urls].map((url) => ({ url, type: "remote" as const, purpose: "cover" as const }));
};

export const collectGenres = Effect.fnUntraced(function* (genres: unknown) {
	if (genres === undefined || genres === null) {
		return null;
	}
	if (!Array.isArray(genres)) {
		return yield* new MediaSandboxError({ message: "MyAnimeList genres must be an array" });
	}
	const genreSet = new Set<string>();
	for (const genre of genres) {
		const name = stringValue(asRecord(genre)?.["name"]);
		if (name) {
			genreSet.add(name);
		}
	}
	return [...genreSet];
});

export const collectSuggestionItems = (entries: unknown, providerSlug: string) => {
	if (!Array.isArray(entries)) {
		return [];
	}
	const suggestionByKey = new Map<string, ProviderDetailsRelatedEntity>();
	for (const entry of entries) {
		const node = asRecord(asRecord(entry)?.["node"]);
		if (!node) {
			continue;
		}
		const idValue = numberValue(node["id"]);
		if (idValue === null) {
			continue;
		}
		const name = stringValue(node["title"]);
		if (!name) {
			continue;
		}
		const externalId = String(Math.trunc(idValue));
		suggestionByKey.set(`${providerSlug}:${externalId}`, { name, externalId, providerSlug });
	}
	return [...suggestionByKey.values()];
};

export const searchMal = (
	host: MyAnimeListHost,
	input: ProviderSearchInput,
	options: { readonly path: "anime" | "manga" },
) =>
	Effect.all([getMalClientId(host), getUserAllowNsfw(host)], { concurrency: "unbounded" }).pipe(
		Effect.flatMap(([clientId, allowNsfw]) => {
			const params = new URLSearchParams({
				q: input.query,
				limit: String(input.pageSize),
				fields: "start_date,main_picture",
				offset: String((input.page - 1) * input.pageSize),
			});
			if (allowNsfw) {
				params.set("nsfw", "true");
			}
			return malGet(host, clientId, `/${options.path}`, params, `${options.path} search`).pipe(
				Effect.map((payloadValue) => {
					const payload = asRecord(payloadValue);
					const hasNextPage = stringValue(asRecord(payload?.["paging"])?.["next"]) !== null;
					const data = payload?.["data"];
					const items = asArray(data).flatMap((entry) => {
						const node = asRecord(asRecord(entry)?.["node"]);
						if (!node) {
							return [];
						}
						const idValue = numberValue(node["id"]);
						const nodeId = idValue === null ? null : Math.trunc(idValue);
						if (nodeId === null || nodeId <= 0) {
							return [];
						}
						const title = stringValue(node["title"]);
						if (!title) {
							return [];
						}
						const image = pickImage(node["main_picture"]);
						const publishYear = parsePublishYear(node["start_date"]);
						return [
							{
								title,
								externalId: String(nodeId),
								...(image === null ? {} : { imageUrl: image }),
								...(publishYear === null ? {} : { metadata: [publishYear] as const }),
							},
						];
					});
					return { items, details: { nextPage: hasNextPage ? input.page + 1 : null } };
				}),
			);
		}),
	);

/**
 * Details of MyAnimeList media read with `fields`: the fields anime and manga share, after the
 * properties `properties` reads for its kind.
 */
export const malMediaDetails = <Properties>(
	host: MyAnimeListHost,
	input: ProviderDetailsInput,
	kind: "anime" | "manga",
	fields: string,
	properties: (payload: null | UnknownRecord) => Properties,
) =>
	Effect.gen(function* () {
		const clientId = yield* getMalClientId(host);
		const params = new URLSearchParams({ fields });
		const payloadValue = yield* malGet(
			host,
			clientId,
			`/${kind}/${encodeURIComponent(input.externalId)}`,
			params,
			`${kind} details`,
		);
		const payload = asRecord(payloadValue);
		const idValue = numberValue(payload?.["id"]);
		const payloadIdentifier = idValue === null ? input.externalId : String(Math.trunc(idValue));
		const title = typeof payload?.["title"] === "string" ? payload["title"] : "";
		if (!title) {
			return yield* Effect.fail({ message: `MyAnimeList ${kind} payload is missing title` });
		}
		const statusValue = stringValue(payload?.["status"]);
		const genres = yield* collectGenres(payload?.["genres"]);
		return {
			name: title,
			relatedEntityGroups: [
				{
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "media-suggestion",
					entities: [
						...collectSuggestionItems(payload?.["related_anime"], "anime.myanimelist"),
						...collectSuggestionItems(payload?.["related_manga"], "manga.myanimelist"),
						...collectSuggestionItems(payload?.["recommendations"], `${kind}.myanimelist`),
					],
				},
				...mediaGenreGroups(kind, genres),
			],
			properties: {
				...properties(payload),
				isNsfw: parseIsNsfw(payload?.["nsfw"]),
				images: collectImages(payload?.["main_picture"]),
				publishDate: parsePublishDate(payload?.["start_date"]),
				publishYear: parsePublishYear(payload?.["start_date"]),
				description: normalizePlainDescription(payload?.["synopsis"]),
				productionStatus: statusValue ? toTitleCase(statusValue) : null,
				providerRating: scaledRating(numberValue(payload?.["mean"]), 10),
				sourceUrl: `https://myanimelist.net/${kind}/${payloadIdentifier}/${title}`,
			},
		};
	});
