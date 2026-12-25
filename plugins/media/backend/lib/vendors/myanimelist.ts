import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import type {
	ProviderDetailsInput,
	ProviderDetailsRelatedEntity,
	ProviderSearchInput,
	ProviderTranslateInput,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Effect, Option } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../failures";
import { searchesAdultTitles } from "../host";
import { collectGenreNames, genreName, mediaGenreGroups } from "../media-genres";
import { normalizePlainDescription } from "../plain-description";
import { scaledRating, type UnknownRecord } from "../records";
import { remoteImages } from "../remote-images";
import { searchItem } from "../search-item";
import { toTitleCaseFromDelimited } from "../title-case";
import { fetchVendorJson } from "./http";

type MyAnimeListHost = Pick<ScriptHost, "httpCall" | "getPluginConfig" | "getUserSettings">;

const MAL_API_BASE_URL = "https://api.myanimelist.net/v2";

const getMalClientId = (host: MyAnimeListHost) =>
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

const malGet = (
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

const parsePublishYear = (startDate: unknown) => {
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

/** `black` marks sexually explicit titles; `gray` marks suggestive ones, which stay unrestricted. */
const parseSexualContent = (nsfw: unknown) => {
	const value = stringValue(nsfw);
	return value === null ? null : value.toLowerCase() === "black";
};

const pickImage = (mainPicture: unknown) => {
	const record = asRecord(mainPicture);
	if (!record) {
		return null;
	}
	return stringValue(record["large"]) ?? stringValue(record["medium"]);
};

const collectSuggestionItems = (entries: unknown, providerSlug: string) => {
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
	Effect.all([getMalClientId(host), searchesAdultTitles(host, input)], {
		concurrency: "unbounded",
	}).pipe(
		Effect.flatMap(([clientId, allowNsfw]) => {
			const params = new URLSearchParams({
				q: input.query,
				limit: String(input.pageSize),
				fields: "start_date,main_picture,synopsis",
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
							searchItem({
								title,
								imageUrl: image,
								metadata: [publishYear],
								externalId: String(nodeId),
								description: node["synopsis"],
							}),
						];
					});
					return { items, details: { nextPage: hasNextPage ? input.page + 1 : null } };
				}),
			);
		}),
	);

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
		const genres = yield* collectGenreNames("MyAnimeList genres", payload?.["genres"], genreName);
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
				sexualContent: parseSexualContent(payload?.["nsfw"]),
				publishDate: parsePublishDate(payload?.["start_date"]),
				publishYear: parsePublishYear(payload?.["start_date"]),
				description: normalizePlainDescription(payload?.["synopsis"]),
				providerRating: scaledRating(numberValue(payload?.["mean"]), 10),
				sourceUrl: `https://myanimelist.net/${kind}/${payloadIdentifier}/${title}`,
				productionStatus: statusValue ? toTitleCaseFromDelimited(statusValue) : null,
				images: remoteImages(
					[asRecord(payload?.["main_picture"])?.["large"], "cover"],
					[asRecord(payload?.["main_picture"])?.["medium"], "cover"],
				),
			},
		};
	});

const malAlternativeTitleKey = (language: string): null | "en" | "ja" => {
	const locale = new Intl.Locale(language);
	const script = locale.maximize().script;
	if (locale.language === "en" && script === "Latn") {
		return "en";
	}
	if (locale.language === "ja" && script === "Jpan") {
		return "ja";
	}
	return null;
};

export const translateMalMedia = (
	host: MyAnimeListHost,
	input: ProviderTranslateInput,
	kind: "anime" | "manga",
) => {
	const titleKey = malAlternativeTitleKey(input.language);
	if (!titleKey) {
		return Effect.succeed({});
	}
	return Effect.gen(function* () {
		const clientId = yield* getMalClientId(host);
		const payload = yield* malGet(
			host,
			clientId,
			`/${kind}/${encodeURIComponent(input.externalId)}`,
			new URLSearchParams({ fields: "alternative_titles" }),
			`${kind} translation`,
		);
		const name = stringValue(asRecord(asRecord(payload)?.["alternative_titles"])?.[titleKey]);
		return name ? { name } : {};
	});
};
