import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { searchPageDetails } from "@ryot-app/plugin-backend-sdk/provider";
import type {
	ProviderDetailsInput,
	ProviderDetailsRelatedEntity,
	ProviderSearchInput,
	ProviderTranslateInput,
} from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { normalizeAnilistDescription } from "../anilist-description";
import { MediaSandboxError, toMediaSandboxError } from "../failures";
import { getUserAllowNsfw } from "../host";
import { mediaGenreGroups } from "../media-genres";
import { numberValue, stringValue, type UnknownRecord } from "../records";
import { toTitleCase } from "../title-case-delimiters";
import { fetchVendorJson, graphqlErrorMessage } from "./http";

export type AnilistMediaType = "ANIME" | "MANGA";

export type AnilistHost = Pick<ScriptHost, "httpCall">;

export const anilistConnection = (value: unknown, field: "edges" | "nodes") => {
	const connection = asRecord(value);
	const items = connection?.[field];
	const hasNextPage = asRecord(connection?.["pageInfo"])?.["hasNextPage"];
	if (!Array.isArray(items) || typeof hasNextPage !== "boolean") {
		throw new MediaSandboxError({ message: `AniList ${field} connection is malformed` });
	}
	return { hasNextPage, items: asArray(items) };
};

export const anilistRelatedPage = (continuation: unknown) => {
	const page = asRecord(continuation)?.["page"];
	if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 2) {
		throw new MediaSandboxError({ message: "Invalid AniList related continuation" });
	}
	return page;
};

export type AnilistTitleLanguage = "native" | "romaji" | "english";

export type AnilistUserHost = Pick<ScriptHost, "httpCall" | "getUserSettings">;

type AnilistRemoteImage = { url: string; type: "remote"; purpose: "cover" | "backdrop" };

const ANILIST_GRAPHQL_URL = "https://graphql.anilist.co";

export const anilistGraphql = (
	host: AnilistHost,
	label: string,
	query: string,
	variables: Readonly<Record<string, unknown>>,
) =>
	fetchVendorJson(host, "Anilist", `Anilist ${label} request failed`, "POST", ANILIST_GRAPHQL_URL, {
		body: JSON.stringify({ query, variables }),
		headers: { Accept: "application/json", "Content-Type": "application/json" },
	}).pipe(
		Effect.flatMap((response) => {
			const payload = asRecord(response);
			const graphQlErrorMessage = graphqlErrorMessage(payload);
			if (graphQlErrorMessage) {
				return Effect.fail(
					new MediaSandboxError({
						message: `Anilist ${label} GraphQL error: ${graphQlErrorMessage}`,
					}),
				);
			}
			return Effect.succeed(asRecord(payload?.["data"]));
		}),
	);

export const normalizeAnilistTitleLanguage = (language: unknown): null | AnilistTitleLanguage => {
	const normalized = typeof language === "string" ? language.trim().toLowerCase() : "";
	return normalized === "english" || normalized === "romaji" || normalized === "native"
		? normalized
		: null;
};

export const bcp47ToAnilistMode = (language: string): null | AnilistTitleLanguage => {
	const locale = new Intl.Locale(language);
	if (locale.language === "en" && locale.maximize().script === "Latn") {
		return "english";
	}
	if (locale.language === "ja" && locale.script === "Latn") {
		return "romaji";
	}
	if (locale.language === "ja" && locale.maximize().script === "Jpan") {
		return "native";
	}
	return null;
};

export const pickAnilistTitle = (title: unknown, language: unknown) => {
	const record = asRecord(title);
	const normalizedLanguage = normalizeAnilistTitleLanguage(language);
	const requested = normalizedLanguage && record ? stringValue(record[normalizedLanguage]) : null;
	return (
		requested ??
		(record ? stringValue(record["english"]) : null) ??
		(record ? stringValue(record["romaji"]) : null) ??
		(record ? stringValue(record["native"]) : null) ??
		""
	);
};

export const pickRequestedAnilistTitle = (title: unknown, language: unknown) => {
	const normalizedLanguage = normalizeAnilistTitleLanguage(language);
	if (!normalizedLanguage) {
		return null;
	}
	const record = asRecord(title);
	return record ? stringValue(record[normalizedLanguage]) : null;
};

export const pickPreferredMediaName = (title: unknown) => {
	const record = asRecord(title);
	return (
		(record ? stringValue(record["userPreferred"]) : null) ??
		(record ? stringValue(record["english"]) : null) ??
		(record ? stringValue(record["romaji"]) : null) ??
		"Loading..."
	);
};

export const parseAnilistId = (externalId: string, label: string) => {
	if (!/^\d+$/.test(externalId)) {
		throw new Error(`externalId must be a numeric Anilist ${label} id`);
	}
	const id = Number(externalId);
	if (!Number.isSafeInteger(id) || id <= 0) {
		throw new Error(`externalId must be a positive safe integer Anilist ${label} id`);
	}
	return id;
};

export const parsePublishYear = (startDate: unknown) => {
	const year = asRecord(startDate)?.["year"];
	return typeof year === "number" && Number.isFinite(year) ? Math.trunc(year) : null;
};

export const mediaScriptSlug = (type: unknown) => {
	if (type === "ANIME") {
		return "anime.anilist";
	}
	if (type === "MANGA") {
		return "manga.anilist";
	}
	return null;
};

export const collectSuggestions = (recommendations: unknown, titleLanguage: unknown) => {
	const suggestionByKey = new Map<string, ProviderDetailsRelatedEntity>();
	const nodes = asRecord(recommendations)?.["nodes"];
	for (const node of asArray(nodes)) {
		const media = asRecord(asRecord(node)?.["mediaRecommendation"]);
		if (!media) {
			continue;
		}
		const id = numberValue(media["id"]);
		if (id === null) {
			continue;
		}
		const name = pickAnilistTitle(media["title"], titleLanguage);
		if (!name) {
			continue;
		}
		const providerSlug = mediaScriptSlug(media["type"]);
		if (!providerSlug) {
			continue;
		}
		const externalId = String(Math.trunc(id));
		suggestionByKey.set(`${providerSlug}:${externalId}`, { name, externalId, providerSlug });
	}
	return [...suggestionByKey.values()];
};

export const pickImage = (coverImage: unknown, bannerImage: unknown) =>
	stringValue(asRecord(coverImage)?.["extraLarge"]) ?? stringValue(bannerImage);

export const collectImages = (coverImage: unknown, bannerImage: unknown) => {
	const urls = new Set<string>();
	const images: AnilistRemoteImage[] = [];
	for (const [candidate, purpose] of [
		[asRecord(coverImage)?.["extraLarge"], "cover"],
		[bannerImage, "backdrop"],
	] as const) {
		const url = stringValue(candidate);
		if (url && !urls.has(url)) {
			urls.add(url);
			images.push({ url, purpose, type: "remote" });
		}
	}
	return images;
};

export const collectGenres = (genres: unknown) => {
	if (genres === undefined || genres === null) {
		return null;
	}
	if (!Array.isArray(genres)) {
		throw new MediaSandboxError({ message: "AniList genres must be an array" });
	}
	const genreSet = new Set<string>();
	for (const genre of genres) {
		const name = stringValue(genre);
		if (name) {
			genreSet.add(name);
		}
	}
	return [...genreSet];
};

export const requireAnilistMedia = (data: null | UnknownRecord, type: AnilistMediaType) => {
	const media = asRecord(data?.["Media"]);
	if (!media) {
		throw new Error("Anilist returned no media data");
	}
	if (media["type"] !== type) {
		throw new Error(
			type === "ANIME"
				? "Anilist media is not an anime entry"
				: "Anilist media is not a manga entry",
		);
	}
	return media;
};

const MEDIA_SEARCH_QUERY = `
query MediaSearchQuery($page: Int!, $perPage: Int!, $search: String!, $type: MediaType!, $isAdult: Boolean) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { total }
    media(search: $search, type: $type, isAdult: $isAdult) {
      id
      bannerImage
      startDate { year }
      coverImage { extraLarge }
      title { english romaji native userPreferred }
    }
  }
}
`;

export const searchAnilistMedia = (
	host: AnilistUserHost,
	input: ProviderSearchInput,
	options: { readonly label: string; readonly type: AnilistMediaType },
) =>
	getUserAllowNsfw(host).pipe(
		Effect.flatMap((allowNsfw) =>
			anilistGraphql(host, `${options.label} search`, MEDIA_SEARCH_QUERY, {
				page: input.page,
				type: options.type,
				search: input.query,
				perPage: input.pageSize,
				...(allowNsfw ? {} : { isAdult: false }),
			}),
		),
		Effect.flatMap((data) => {
			const pageData = asRecord(data?.["Page"]);
			if (!pageData) {
				return Effect.fail(
					new MediaSandboxError({ message: "Anilist returned invalid response structure" }),
				);
			}
			const totalValue = numberValue(asRecord(pageData["pageInfo"])?.["total"]);
			const totalItems = totalValue === null ? 0 : Math.max(0, Math.trunc(totalValue));
			const mediaItems = asArray(pageData["media"]);
			const items = mediaItems.flatMap((item) => {
				const media = asRecord(item);
				if (!media) {
					return [];
				}
				const idValue = numberValue(media["id"]);
				const mediaId = idValue === null ? null : Math.trunc(idValue);
				if (mediaId === null || mediaId <= 0) {
					return [];
				}
				const title = pickAnilistTitle(media["title"], "english");
				if (!title) {
					return [];
				}
				const image = pickImage(media["coverImage"], media["bannerImage"]);
				const publishYear = parsePublishYear(media["startDate"]);
				return [
					{
						title,
						externalId: String(mediaId),
						...(image === null ? {} : { imageUrl: image }),
						...(publishYear === null ? {} : { metadata: [publishYear] as const }),
					},
				];
			});
			return Effect.succeed({ items, details: searchPageDetails(input, totalItems) });
		}),
	);

/** Searches an AniList page of `field` with `query`; `item` reads each entry into search items. */
export const searchAnilistPage = <Item>(
	host: AnilistHost,
	input: ProviderSearchInput,
	label: string,
	query: string,
	field: "staff" | "studios",
	item: (record: UnknownRecord) => ReadonlyArray<Item>,
) =>
	anilistGraphql(host, `${label} search`, query, {
		page: input.page,
		search: input.query,
		perPage: input.pageSize,
	}).pipe(
		Effect.map((data) => {
			const pageData = asRecord(data?.["Page"]);
			if (!pageData) {
				throw new Error("Anilist returned invalid response structure");
			}
			const totalValue = numberValue(asRecord(pageData["pageInfo"])?.["total"]);
			const totalItems = totalValue === null ? 0 : Math.max(0, Math.trunc(totalValue));
			const items = asArray(pageData[field]).flatMap((entry) => {
				const record = asRecord(entry);
				return record ? item(record) : [];
			});
			return { items, details: searchPageDetails(input, totalItems) };
		}),
	);

const MEDIA_TRANSLATION_QUERY = `
query MediaTranslationQuery($id: Int!) {
  Media(id: $id) {
    id
    type
    title { english romaji native userPreferred }
  }
}
`;

export const translateAnilistMedia = (
	host: AnilistHost,
	input: ProviderTranslateInput,
	options: { readonly label: string; readonly type: AnilistMediaType },
) => {
	const titleLanguage = bcp47ToAnilistMode(input.language);
	if (!titleLanguage) {
		return Effect.succeed({});
	}
	const mediaId = parseAnilistId(input.externalId, "media");
	return anilistGraphql(host, `${options.label} translation`, MEDIA_TRANSLATION_QUERY, {
		id: mediaId,
	}).pipe(
		Effect.map((data) => {
			const media = requireAnilistMedia(data, options.type);
			const name = pickRequestedAnilistTitle(media["title"], titleLanguage);
			return name ? { name } : {};
		}),
	);
};

/**
 * Details of AniList media read with `query`: the fields anime and manga share, after the related
 * groups and properties `extend` reads for its kind.
 */
export const anilistMediaDetails = <Group, Properties, Failure>(
	host: AnilistHost,
	input: ProviderDetailsInput,
	kind: { readonly type: AnilistMediaType; readonly label: "anime" | "manga" },
	query: string,
	extend: (
		media: UnknownRecord,
		mediaId: number,
	) => Effect.Effect<
		{ readonly properties: Properties; readonly relatedEntityGroups: ReadonlyArray<Group> },
		Failure
	>,
) => {
	const titleLanguage = bcp47ToAnilistMode("en") ?? "english";
	return Effect.gen(function* () {
		const mediaId = yield* Effect.try({
			catch: toMediaSandboxError,
			try: () => parseAnilistId(input.externalId, "media"),
		});
		const data = yield* anilistGraphql(host, `${kind.label} details`, query, { id: mediaId });
		const media = yield* Effect.try({
			catch: toMediaSandboxError,
			try: () => requireAnilistMedia(data, kind.type),
		});
		const idValue = numberValue(media["id"]);
		const payloadIdentifier = idValue === null ? input.externalId : String(Math.trunc(idValue));
		const title = pickAnilistTitle(media["title"], titleLanguage);
		if (!title) {
			return yield* Effect.fail({ message: `Anilist ${kind.label} payload is missing title` });
		}
		const statusValue = stringValue(media["status"]);
		const genres = yield* Effect.try({
			catch: toMediaSandboxError,
			try: () => collectGenres(media["genres"]),
		});
		const extended = yield* extend(media, mediaId);
		return {
			name: title,
			relatedEntityGroups: [
				...extended.relatedEntityGroups,
				{
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "media-suggestion",
					entities: collectSuggestions(media["recommendations"], titleLanguage),
				},
				...mediaGenreGroups(kind.label, genres),
			],
			properties: {
				...extended.properties,
				publishYear: parsePublishYear(media["startDate"]),
				providerRating: numberValue(media["averageScore"]),
				productionStatus: statusValue ? toTitleCase(statusValue) : null,
				images: collectImages(media["coverImage"], media["bannerImage"]),
				isNsfw: typeof media["isAdult"] === "boolean" ? media["isAdult"] : null,
				description: yield* normalizeAnilistDescription(media["description"], "https://anilist.co"),
				sourceUrl: `https://anilist.co/${kind.label}/${payloadIdentifier}/${encodeURIComponent(title)}`,
			},
		};
	});
};
