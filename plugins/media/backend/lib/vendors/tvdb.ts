import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { decodeHttpJson } from "@ryot-io/plugin-backend-sdk/http";
import type { ProviderSearchInput } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { languageCodeForIso6393 } from "@ryot-io/plugin-kit/languages";

import type { CreditRoleCode } from "../../../shared/credit-roles";
import { isCreditInventoryArray } from "../credit-inventory";
import { MediaSandboxError } from "../failures";
import { cacheBestEffort } from "../host";
import { normalizePlainDescription } from "../plain-description";
import { recordsValue, type UnknownRecord } from "../records";
import { remoteImages } from "../remote-images";
import { createRoleAccumulator, type CreditRole, creditRoleProperties } from "../role-accumulator";
import { searchItem } from "../search-item";
import { youtubeIdFromUrl, youtubeTrailers } from "../trailers";
import { mediaTranslationResult } from "../translation-result";
import { fetchVendorJson } from "./http";

export type TvdbHost = Pick<
	ScriptHost,
	"log" | "httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;

type RemoteImage = { url: string; type: "remote"; purpose: TvdbImagePurpose };
type TvdbImagePurpose = "logo" | "cover" | "still" | "profile" | "artwork" | "backdrop";

const TVDB_BASE_URL = "https://api4.thetvdb.com/v4";
const TOKEN_CACHE_KEY = "tvdb_access_token";
// TVDB tokens are valid for 30 days; cache for 23 hours as a safety buffer.
const TOKEN_CACHE_TTL_SECONDS = 23 * 60 * 60;

const firstStringValue = (record: UnknownRecord, keys: readonly string[]) =>
	keys.reduce<null | string>((value, key) => value ?? stringValue(record[key]), null);

const getTvdbApiKey = (host: TvdbHost) =>
	host.getPluginConfig({ required: ["tvdbApiKey"] }).pipe(
		Effect.mapBoth({
			onSuccess: ({ tvdbApiKey }) => tvdbApiKey,
			onFailure: (error) => ({
				...error,
				message: error.message || "Failed to retrieve TVDB API key",
			}),
		}),
		Effect.flatMap((value) => {
			const key = stringValue(value);
			if (!key) {
				return Effect.fail(
					new MediaSandboxError({
						message: "TVDB API key is not configured. Set tvdbApiKey in the plugin configuration.",
					}),
				);
			}
			return Effect.succeed(key);
		}),
	);

const getTvdbAccessToken = (host: TvdbHost) =>
	host.getCachedValue(TOKEN_CACHE_KEY).pipe(
		Effect.orElseSucceed(() => null),
		Effect.flatMap((cached) => {
			const cachedToken = stringValue(cached);
			if (cachedToken) {
				return Effect.succeed(cachedToken);
			}
			return getTvdbApiKey(host).pipe(
				Effect.flatMap((apiKey) =>
					fetchVendorJson(
						host,
						"TVDB",
						"TVDB login request failed",
						"POST",
						`${TVDB_BASE_URL}/login`,
						{
							idempotent: true,
							body: JSON.stringify({ apikey: apiKey }),
							headers: { "Content-Type": "application/json" },
						},
					),
				),
				Effect.flatMap((response) => {
					const payload = asRecord(response);
					const token = stringValue(asRecord(payload?.["data"])?.["token"]);
					if (payload?.["status"] !== "success" || !token) {
						return Effect.fail(new MediaSandboxError({ message: "TVDB login returned no token" }));
					}
					const accessToken = `Bearer ${token}`;
					return cacheBestEffort(host, TOKEN_CACHE_KEY, accessToken, TOKEN_CACHE_TTL_SECONDS);
				}),
			);
		}),
	);

const tvdbRequest = (
	host: TvdbHost,
	path: string,
	params: undefined | Readonly<Record<string, string>>,
	options: { readonly allowMissing: boolean },
) =>
	getTvdbAccessToken(host).pipe(
		Effect.flatMap((token) => {
			const query =
				params && Object.keys(params).length > 0
					? `?${new URLSearchParams(params).toString()}`
					: "";
			return host
				.httpCall("GET", `${TVDB_BASE_URL}${path}${query}`, { headers: { Authorization: token } })
				.pipe(
					Effect.catch((error) =>
						options.allowMissing
							? Effect.succeed(null)
							: Effect.fail({ ...error, message: error.message || `TVDB request failed: ${path}` }),
					),
					Effect.flatMap((response) =>
						response === null
							? Effect.succeed(null)
							: decodeHttpJson(response.body, "TVDB").pipe(
									Effect.flatMap((decoded) => {
										const payload = asRecord(decoded);
										if (!payload) {
											return Effect.fail(
												new MediaSandboxError({
													message: "TVDB returned an invalid response object",
												}),
											);
										}
										const payloadStatus = payload["status"];
										if (payloadStatus && payloadStatus !== "success") {
											const message = stringValue(payload["message"]) ?? stringValue(payloadStatus);
											return (
												message === null
													? Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
															payloadStatus,
														).pipe(Effect.orDie)
													: Effect.succeed(message)
											).pipe(
												Effect.flatMap((detail) =>
													Effect.fail(
														new MediaSandboxError({ message: `TVDB API error: ${detail}` }),
													),
												),
											);
										}
										return Effect.succeed(payload);
									}),
								),
					),
				);
		}),
	);

export const tvdbGet = (host: TvdbHost, path: string, params?: Readonly<Record<string, string>>) =>
	tvdbRequest(host, path, params, { allowMissing: false }).pipe(
		Effect.filterOrFail(
			(payload) => payload !== null,
			() => new MediaSandboxError({ message: `TVDB request failed: ${path}` }),
		),
	);

export const tvdbGetOptional = (
	host: TvdbHost,
	path: string,
	params?: Readonly<Record<string, string>>,
) => tvdbRequest(host, path, params, { allowMissing: true });

export const bcp47ToTvdb = (language: string) => {
	const [base = ""] = language.trim().toLowerCase().split("-");
	const code = languageCodeForIso6393(base);
	if (code === undefined) {
		throw new Error(`Unsupported translation language: ${language}`);
	}
	return code;
};

const getTranslationRecord = (payload: null | UnknownRecord) => {
	const data = payload?.["data"];
	const entries = asArray(data);
	return asRecord(
		entries.find((entry) => asRecord(entry)?.["isPrimary"] === true) ?? entries[0] ?? data,
	);
};

export const getTranslationFields = (payload: null | UnknownRecord) => {
	const record = getTranslationRecord(payload);
	return {
		name: record ? stringValue(record["name"]) : null,
		description: record ? stringValue(record["overview"]) : null,
	};
};

export const getLocalizedArtwork = (
	artworks: unknown,
	language: string,
	purpose: TvdbImagePurpose,
) => {
	const artwork = recordsValue(artworks).find(
		(art) => stringValue(art["language"]) === language && stringValue(art["image"]),
	);
	const image = artwork ? stringValue(artwork["image"]) : null;
	return image ? { purpose, url: image, type: "remote" as const } : null;
};

export const buildTranslationResult = (
	translationData: null | UnknownRecord,
	image: null | RemoteImage,
) => {
	const { name, description } = getTranslationFields(translationData);
	return mediaTranslationResult(name, normalizePlainDescription(description) ?? description, image);
};

const getArtworkPurpose = (artwork: UnknownRecord) => {
	const artworkType = firstStringValue(artwork, ["type", "artworkType", "artwork_type", "kind"]);
	const normalizedType = artworkType?.toLowerCase();
	if (normalizedType?.includes("poster") || normalizedType?.includes("cover")) {
		return "cover" as const;
	}
	if (
		normalizedType?.includes("backdrop") ||
		normalizedType?.includes("background") ||
		normalizedType?.includes("banner")
	) {
		return "backdrop" as const;
	}
	return "artwork" as const;
};

export const collectImages = (
	mainImages: readonly unknown[],
	artworks: unknown,
	mainPurpose: TvdbImagePurpose,
) =>
	remoteImages(
		...mainImages.map((image) => [image, mainPurpose] as const),
		...recordsValue(artworks).map((art) => [art["image"], getArtworkPurpose(art)] as const),
	);

export const collectTrailers = (trailers: unknown) =>
	youtubeTrailers(
		recordsValue(trailers).map((trailer) => ({
			name: stringValue(trailer["name"]),
			youtubeId: youtubeIdFromUrl(stringValue(trailer["url"])),
		})),
	);

export const collectCompanyTypes = (companyTypes: unknown) =>
	new Map(
		recordsValue(companyTypes).flatMap((companyType) => {
			const id = numberValue(companyType["companyTypeId"]);
			const name = stringValue(companyType["companyTypeName"]);
			return id === null || !name ? [] : ([[Math.trunc(id), name]] as const);
		}),
	);

const TVDB_COMPANY_ROLES: ReadonlyArray<readonly [string, CreditRoleCode]> = [
	["studio", "studio"],
	["network", "network"],
	["production", "production_company"],
	["distributor", "distributor"],
	["special_effects", "special_effects"],
];

export const isTvdbCompanyInventory = (value: unknown) => {
	if (Array.isArray(value)) {
		return isCreditInventoryArray(value, "id");
	}
	const group = asRecord(value);
	if (group === null) {
		return false;
	}
	const keys = Object.keys(group);
	return (
		(keys.length === 0 || TVDB_COMPANY_ROLES.some(([key]) => Object.hasOwn(group, key))) &&
		TVDB_COMPANY_ROLES.every(
			([key]) => !Object.hasOwn(group, key) || isCreditInventoryArray(group[key], "id"),
		)
	);
};

export const collectCompanies = (
	companies: unknown,
	companyTypes: ReadonlyMap<number, string> = new Map(),
) => {
	const related = createRoleAccumulator();
	const addCompanies = (
		values: unknown,
		getRole: (company: UnknownRecord) => null | CreditRole,
	) => {
		for (const company of recordsValue(values)) {
			const id = numberValue(company["id"]);
			if (id === null) {
				continue;
			}
			related.add({
				providerSlug: "company.tvdb",
				externalId: String(Math.trunc(id)),
				name: stringValue(company["name"]) ?? "Loading...",
				relationshipProperties: creditRoleProperties(getRole(company)),
			});
		}
	};

	if (Array.isArray(companies)) {
		addCompanies(companies, (company) => {
			const companyType = numberValue(company["primaryCompanyType"]);
			const name = companyType === null ? undefined : companyTypes.get(Math.trunc(companyType));
			return name === undefined ? null : { name };
		});
		return related.entities;
	}

	const companiesRecord = asRecord(companies);
	if (!companiesRecord) {
		return [];
	}
	for (const [key, code] of TVDB_COMPANY_ROLES) {
		addCompanies(companiesRecord[key], () => ({ code }));
	}
	return related.entities;
};

const tvdbCastTypes = new Set(["cast", "actor", "actress", "guest star", "voice actor"]);
const tvdbCrewTypes = new Set([
	"crew",
	"editor",
	"writer",
	"creator",
	"composer",
	"director",
	"producer",
	"cinematographer",
	"executive producer",
	"production designer",
]);

export const getTvdbCreditRelationshipProperties = (credit: UnknownRecord) => {
	const role = stringValue(credit["peopleType"]) ?? stringValue(credit["people_type"]);
	const characterName = stringValue(credit["name"]);
	const normalizedRole = role?.trim().toLowerCase();
	let creditKind: "cast" | "crew" | undefined;
	if (normalizedRole && tvdbCastTypes.has(normalizedRole)) {
		creditKind = "cast";
	} else if (normalizedRole && tvdbCrewTypes.has(normalizedRole)) {
		creditKind = "crew";
	}
	const order = ["sort", "sortOrder", "sort_order", "order"]
		.map((key) => numberValue(credit[key]))
		.find((value) => value !== null);
	const department = stringValue(credit["department"]);
	let isGuest: boolean | undefined;
	if (typeof credit["isGuest"] === "boolean") {
		isGuest = credit["isGuest"];
	} else if (typeof credit["is_guest"] === "boolean") {
		isGuest = credit["is_guest"];
	} else if (normalizedRole === "guest star") {
		isGuest = true;
	}
	let isUncredited: boolean | undefined;
	if (typeof credit["isUncredited"] === "boolean") {
		isUncredited = credit["isUncredited"];
	} else if (typeof credit["is_uncredited"] === "boolean") {
		isUncredited = credit["is_uncredited"];
	} else if (creditKind !== "crew" && characterName !== null) {
		isUncredited = /\(uncredited\)\s*$/i.test(characterName);
	}

	return {
		roles: role ? [role] : [],
		...(characterName === null ? {} : { character: characterName }),
		...(order === undefined ? {} : { order: Math.trunc(order) }),
		...(creditKind === undefined ? {} : { creditKinds: [creditKind] }),
		...(department === null ? {} : { departments: [department] }),
		...(isGuest === undefined ? {} : { isGuest }),
		...(isUncredited === undefined ? {} : { isUncredited }),
	};
};

export const collectPeople = (characters: unknown) => {
	const related = createRoleAccumulator();
	for (const character of recordsValue(asArray(characters))) {
		const peopleId = numberValue(character["peopleId"]);
		if (peopleId === null) {
			continue;
		}
		related.add({
			providerSlug: "person.tvdb",
			externalId: String(Math.trunc(peopleId)),
			name: stringValue(character["personName"]) ?? "Loading...",
			relationshipProperties: getTvdbCreditRelationshipProperties(character),
		});
	}

	return related.entities;
};

export const searchTvdb = (
	host: TvdbHost,
	input: ProviderSearchInput,
	options: {
		readonly type: string;
		readonly year?: null | number;
		readonly nameKeys: readonly string[];
		readonly imageKeys?: readonly string[];
	},
) => {
	const offset = (input.page - 1) * input.pageSize;
	return tvdbGet(host, "/search", {
		query: input.query,
		type: options.type,
		offset: String(offset),
		limit: String(input.pageSize),
		...(options.year == null ? {} : { year: String(options.year) }),
	}).pipe(
		Effect.map((data) => {
			const results = recordsValue(data["data"]);
			const links = asRecord(data["links"]);
			const totalItems = numberValue(links?.["total_items"]) ?? results.length + offset;
			const hasNext = links?.["next"] != null;
			const imageKeys = options.imageKeys ?? ["poster", "image_url"];
			const items = results.flatMap((item) => {
				const id = stringValue(item["tvdb_id"]);
				const title = firstStringValue(item, options.nameKeys);
				if (!id || !title) {
					return [];
				}
				const imageValue = imageKeys.reduce<unknown>((value, key) => value ?? item[key], null);
				const image = stringValue(imageValue);
				return [
					searchItem({
						title,
						externalId: id,
						imageUrl: image,
						description: item["overview"],
						metadata: [
							stringValue(item["director"]) ?? stringValue(item["network"]),
							stringValue(item["year"]),
						],
					}),
				];
			});
			return { items, details: { totalItems, nextPage: hasNext ? input.page + 1 : null } };
		}),
	);
};
