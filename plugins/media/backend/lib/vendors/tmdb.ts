import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import type {
	ProviderDetailsRelatedEntity,
	ProviderResolveInput,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { canonicalLanguageCode } from "@ryot-io/plugin-kit/languages";

import type { CreditRoleCode } from "../../../shared/credit-roles";
import type { WatchProviderOffer } from "../../../shared/watch-provider";
import type { MediaTrendingProviderOutput } from "../../contracts/workflows";
import { mediaFailureMessage } from "../error-message";
import { MediaSandboxError } from "../failures";
import { searchesAdultTitles } from "../host";
import { parsePublishYear } from "../parse-publish-year";
import { recordsValue, type UnknownRecord } from "../records";
import { createRoleAccumulator, type CreditRole, creditRoleProperties } from "../role-accumulator";
import { searchItem } from "../search-item";
import type { YearSearchInput } from "../search-year";
import { youtubeTrailers } from "../trailers";
import { trendingChanges } from "../trending";
import { fetchVendorJson } from "./http";
import { getImageUrl, tmdbArtwork, type TmdbImagePurpose } from "./tmdb-artwork";
import { canonicalTmdbLanguageCode, tmdbLanguageCode } from "./tmdb-language";

export type TmdbHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;
type TmdbTrendingHost = TmdbHost & Pick<ScriptHost, "log">;

const TMDB_URL = "https://api.themoviedb.org";

export type TmdbAccess = { readonly url: string; readonly token: string };

const tmdbAccess = (config: Readonly<Record<string, unknown>>) => {
	const token = stringValue(config["tmdbAccessToken"]);
	return token
		? Effect.succeed<TmdbAccess>({
				token,
				url: (stringValue(config["tmdbUrl"]) ?? TMDB_URL).replace(/\/+$/, ""),
			})
		: Effect.fail(
				new MediaSandboxError({
					message:
						"TMDB access token is not configured. Set tmdbAccessToken in the plugin configuration.",
				}),
			);
};

export const getTmdbAccess = (host: TmdbHost) =>
	host
		.getPluginConfig({ optional: ["tmdbUrl"], required: ["tmdbAccessToken"] })
		.pipe(Effect.flatMap(tmdbAccess));

export const tmdbGet = (
	host: TmdbHost,
	path: string,
	params: Readonly<Record<string, string>>,
	{ url, token }: TmdbAccess,
) => {
	const query = new URLSearchParams(params);
	return fetchVendorJson(
		host,
		"TMDB",
		`TMDB request failed: ${path}`,
		"GET",
		`${url}/3${path}?${query.toString()}`,
		{ headers: { Authorization: `Bearer ${token}` } },
	).pipe(
		Effect.flatMap((response) => {
			const payload = asRecord(response);
			if (!payload) {
				return Effect.fail(
					new MediaSandboxError({ message: "TMDB returned an invalid response object" }),
				);
			}
			const statusCode = numberValue(payload["status_code"]);
			if (statusCode !== null && statusCode !== 1) {
				return Effect.fail(
					new MediaSandboxError({
						message:
							stringValue(payload["status_message"]) ?? `TMDB API error (status ${statusCode})`,
					}),
				);
			}
			return Effect.succeed(payload);
		}),
	);
};

const recordLanguage = (record: undefined | UnknownRecord) => {
	const code = stringValue(record?.["iso_639_1"]);
	return code === null ? undefined : canonicalTmdbLanguageCode(code);
};

export const primaryTmdbArtwork = (posterPath: unknown, backdropPath: unknown) =>
	[tmdbArtwork(posterPath, "cover"), tmdbArtwork(backdropPath, "backdrop")].filter(
		(image) => image !== undefined,
	);

export const tmdbTitleArtworkSections = [
	["posters", "cover"],
	["backdrops", "backdrop"],
	["logos", "logo"],
] as const;

export const tmdbArtworkInventory = Effect.fnUntraced(function* (
	host: TmdbHost,
	path: string,
	sections: ReadonlyArray<readonly [string, TmdbImagePurpose]>,
) {
	const access = yield* getTmdbAccess(host);
	const resource = yield* tmdbGet(host, `${path}/images`, {}, access);
	const assets = [];
	for (const [section, purpose] of sections) {
		const values = resource[section];
		if (!Array.isArray(values)) {
			return {
				assets: [],
				coverage: {
					status: "source-limited" as const,
					reason: `TMDB omitted the ${section} inventory`,
				},
			};
		}
		for (const value of values) {
			const row = asRecord(value);
			const image = tmdbArtwork(row?.["file_path"], purpose, recordLanguage(row ?? undefined));
			if (image === undefined) {
				return {
					assets: [],
					coverage: {
						status: "source-limited" as const,
						reason: `TMDB returned an invalid image in ${section}`,
					},
				};
			}
			assets.push(image);
		}
	}
	return { assets, coverage: { status: "complete" as const } };
});

export const tmdbLocalizedImages = (
	host: TmdbHost,
	path: string,
	langCode: string,
	access: TmdbAccess,
) => tmdbGet(host, path, { include_image_language: tmdbLanguageCode(langCode) }, access);

type TmdbWatchProvider = { name: string; image: null | string; offers: WatchProviderOffer[] };
type TmdbWatchProviderCountry = {
	country: string;
	link: null | string;
	providers: TmdbWatchProvider[];
};

const tmdbOfferKeys: ReadonlyArray<readonly [string, WatchProviderOffer]> = [
	["flatrate", "stream"],
	["free", "free"],
	["ads", "ads"],
	["rent", "rent"],
	["buy", "buy"],
];

const collectCountryWatchProviders = (countryOffers: UnknownRecord) => {
	const providers = new Map<string, TmdbWatchProvider>();
	for (const [key, offer] of tmdbOfferKeys) {
		for (const entry of recordsValue(countryOffers[key])) {
			const name = stringValue(entry["provider_name"]);
			if (!name) {
				continue;
			}
			const provider = providers.get(name) ?? {
				name,
				offers: [],
				image: getImageUrl(entry["logo_path"], "logo"),
			};
			providers.set(name, provider);
			if (!provider.offers.includes(offer)) {
				provider.offers.push(offer);
			}
		}
	}
	return [...providers.values()];
};

export const collectWatchProviders = (payload: unknown) => {
	const results = asRecord(asRecord(payload)?.["results"]);
	if (!results) {
		return [];
	}
	const countries: TmdbWatchProviderCountry[] = [];
	for (const country of Object.keys(results).sort()) {
		const countryOffers = asRecord(results[country]);
		if (!countryOffers) {
			continue;
		}
		const providers = collectCountryWatchProviders(countryOffers);
		if (providers.length > 0) {
			countries.push({ country, providers, link: stringValue(countryOffers["link"]) });
		}
	}
	return countries;
};

export const collectTrailers = (payload: unknown) => {
	const videos = recordsValue(asRecord(payload)?.["results"]).filter(
		(video) => video["site"] === "YouTube",
	);
	const ofType = (type: string) => videos.filter((video) => video["type"] === type);
	const trailers = ofType("Trailer");
	const listed = trailers.length > 0 ? trailers : ofType("Teaser");
	const official = listed.filter((video) => video["official"] === true);
	return youtubeTrailers(
		[...official, ...listed].map((video) => ({
			name: stringValue(video["name"]),
			youtubeId: stringValue(video["key"]),
		})),
	);
};

export const collectSuggestions = (
	results: unknown,
	options: { readonly providerSlug: string; readonly nameKeys: readonly string[] },
) => {
	const suggestions = new Map<string, ProviderDetailsRelatedEntity>();
	for (const result of recordsValue(results)) {
		const id = numberValue(result["id"]);
		const name = options.nameKeys.reduce<null | string>(
			(value, key) => value ?? stringValue(result[key]),
			null,
		);
		if (id === null || !name) {
			continue;
		}
		const externalId = String(Math.trunc(id));
		suggestions.set(`${options.providerSlug}:${externalId}`, {
			name,
			externalId,
			providerSlug: options.providerSlug,
		});
	}
	return [...suggestions.values()];
};

export const collectPeople = (
	cast: unknown,
	crew: unknown,
	createdBy?: unknown,
	options: {
		/** An episode's own guest stars, credited after its cast. */
		readonly guestStars?: unknown;
		readonly guestStarInventoryComplete?: boolean;
		readonly currentRegularCast?: ReadonlySet<string>;
		readonly guestStarAppearances?: ReadonlyMap<string, number>;
	} = {},
) => {
	const related = createRoleAccumulator();
	const addPerson = (
		person: UnknownRecord,
		role: null | CreditRole,
		creditOptions: {
			readonly isGuest?: boolean;
			readonly order?: null | number;
			readonly character?: null | string;
			readonly department?: null | string;
			readonly creditKind?: "cast" | "crew";
		} = {},
	) => {
		const name = stringValue(person["name"]) ?? "Loading...";
		const id = numberValue(person["id"]);
		if (id === null) {
			return;
		}
		const character = stringValue(creditOptions.character);
		const externalId = String(Math.trunc(id));
		related.add({
			name,
			externalId,
			providerSlug: "person.tmdb",
			relationshipProperties: {
				...creditRoleProperties(role),
				...(character === null ? {} : { character }),
				...(creditOptions.order === null || creditOptions.order === undefined
					? {}
					: { order: Math.trunc(creditOptions.order) }),
				...(creditOptions.creditKind === undefined
					? {}
					: { creditKinds: [creditOptions.creditKind] }),
				...(creditOptions.department ? { departments: [creditOptions.department] } : {}),
				...(creditOptions.isGuest === undefined ? {} : { isGuest: creditOptions.isGuest }),
				...(character === null ? {} : { isUncredited: /\(uncredited\)\s*$/i.test(character) }),
			},
		});
	};

	for (const creator of recordsValue(createdBy)) {
		addPerson(creator, { code: "creator" }, { creditKind: "crew" });
	}
	for (const [index, member] of recordsValue(cast).entries()) {
		const id = numberValue(member["id"]);
		const externalId = id === null ? null : String(Math.trunc(id));
		const order = numberValue(member["order"]);
		const aggregateRoles = recordsValue(member["roles"]);
		const roles = aggregateRoles.length > 0 ? aggregateRoles : [member];
		for (const castRole of roles) {
			const character = stringValue(castRole["character"]) ?? stringValue(member["character"]);
			const totalEpisodeCount = numberValue(member["total_episode_count"]);
			const guestCount = externalId
				? (options.guestStarAppearances?.get(externalId) ??
					(options.guestStarInventoryComplete ? 0 : undefined))
				: undefined;
			const isRegular = externalId ? options.currentRegularCast?.has(externalId) === true : false;
			let isGuest: boolean | undefined;
			if (isRegular) {
				isGuest = false;
			} else if (totalEpisodeCount !== null && totalEpisodeCount > 0 && guestCount !== undefined) {
				if (guestCount >= totalEpisodeCount) {
					isGuest = true;
				} else if (options.guestStarInventoryComplete) {
					isGuest = false;
				}
			}
			const guestClassification =
				isGuest ?? (externalId && options.guestStarAppearances === undefined ? false : undefined);
			addPerson(
				member,
				{ code: "actor" },
				{
					character,
					creditKind: "cast",
					department: "Acting",
					order: order ?? index,
					...(guestClassification === undefined ? {} : { isGuest: guestClassification }),
				},
			);
		}
	}
	const castCount = recordsValue(cast).length;
	for (const [index, guest] of recordsValue(options.guestStars).entries()) {
		addPerson(
			guest,
			{ code: "actor" },
			{
				isGuest: true,
				creditKind: "cast",
				department: "Acting",
				character: stringValue(guest["character"]),
				order: castCount + (numberValue(guest["order"]) ?? index),
			},
		);
	}
	for (const member of recordsValue(crew)) {
		const listedJobs = recordsValue(member["jobs"]);
		const jobs = listedJobs.length > 0 ? listedJobs : [member];
		for (const crewJob of jobs) {
			const job = stringValue(crewJob["job"]);
			addPerson(member, job === null ? null : { name: job }, {
				creditKind: "crew",
				department: stringValue(member["department"]) ?? stringValue(crewJob["department"]),
			});
		}
	}
	return related.entities;
};

export const collectCompanies = (
	companyGroups: ReadonlyArray<readonly [unknown, CreditRoleCode]>,
) => {
	const related = createRoleAccumulator();
	for (const [companiesList, code] of companyGroups) {
		for (const company of recordsValue(companiesList)) {
			const id = numberValue(company["id"]);
			if (id === null) {
				continue;
			}
			related.add({
				providerSlug: "company.tmdb",
				externalId: String(Math.trunc(id)),
				name: stringValue(company["name"]) ?? "Loading...",
				relationshipProperties: { roles: [], roleCodes: [code] },
			});
		}
	}
	return related.entities;
};

const fetchTrendingItems = (
	host: TmdbHost,
	path: string,
	language: string,
	access: TmdbAccess,
	options: { readonly providerSlug: string; readonly nameKeys: readonly string[] },
) =>
	Effect.gen(function* () {
		const results: unknown[] = [];
		for (const page of [1, 2, 3]) {
			const data = yield* tmdbGet(host, path, { language, page: String(page) }, access);
			results.push(...asArray(data["results"]));
		}
		return collectSuggestions(results, options).map(({ name, externalId }) => ({
			name,
			externalId,
		}));
	});

export const runTmdbTrending = (
	host: TmdbTrendingHost,
	options: {
		readonly path: string;
		readonly language: string;
		readonly providerSlug: string;
		readonly entitySchemaSlug: string;
		readonly nameKeys: readonly string[];
	},
) =>
	Effect.gen(function* () {
		const items = yield* getTmdbAccess(host).pipe(
			Effect.flatMap((access) =>
				fetchTrendingItems(host, options.path, options.language, access, {
					nameKeys: options.nameKeys,
					providerSlug: options.providerSlug,
				}),
			),
			Effect.catch((error) =>
				host
					.log([
						{
							level: "warning",
							message: "trending provider skipped",
							attributes: { error: mediaFailureMessage(error), providerSlug: options.providerSlug },
						},
					])
					.pipe(
						Effect.orElseSucceed(() => null),
						Effect.as(null),
					),
			),
		);
		if (items === null) {
			return { output: { status: "failed" } satisfies typeof MediaTrendingProviderOutput.Type };
		}
		return {
			changes: yield* trendingChanges(options.entitySchemaSlug, items),
			output: {
				status: "fetched",
				itemCount: items.length,
			} satisfies typeof MediaTrendingProviderOutput.Type,
		};
	});

export const parseTranslationLanguage = (language: string) => {
	const locale = new Intl.Locale(language);
	const langCode = canonicalLanguageCode(locale.language) ?? locale.language;
	const maximized = new Intl.Locale(langCode, {
		...(locale.region === undefined ? {} : { region: locale.region }),
		...(locale.script === undefined ? {} : { script: locale.script }),
	}).maximize();
	return {
		langCode,
		script: maximized.script,
		region: locale.region ?? (locale.script ? maximized.region : null) ?? null,
	};
};

export const orderedTranslationCandidates = (
	translationsData: UnknownRecord,
	langCode: string,
	region: null | string,
	script: string | undefined,
) => {
	const candidates = recordsValue(translationsData["translations"]).filter((entry) => {
		if (recordLanguage(entry) !== langCode) {
			return false;
		}
		const country = stringValue(entry["iso_3166_1"]);
		return (
			new Intl.Locale(langCode, country ? { region: country } : {}).maximize().script === script
		);
	});
	const regionMatch = region
		? candidates.find((entry) => stringValue(entry["iso_3166_1"])?.toUpperCase() === region)
		: null;
	return regionMatch
		? [regionMatch, ...candidates.filter((entry) => entry !== regionMatch)]
		: candidates;
};

export const firstTranslationValue = (
	candidates: readonly UnknownRecord[],
	extract: (data: UnknownRecord) => unknown,
) => {
	for (const entry of candidates) {
		const data = asRecord(entry["data"]);
		const value = data ? stringValue(extract(data)) : null;
		if (value) {
			return value;
		}
	}
	return null;
};

export const getLocalizedTmdbArtwork = (
	imagesData: UnknownRecord,
	imageKey: string,
	langCode: string,
	purpose: TmdbImagePurpose,
) => {
	const localizedImage = recordsValue(imagesData[imageKey]).find(
		(image) =>
			recordLanguage(image) === langCode && stringValue(image["file_path"])?.startsWith("/"),
	);
	return tmdbArtwork(localizedImage?.["file_path"], purpose, langCode);
};

/** Search details from a TMDB search response, which pages by its own fixed page size. */
export const tmdbSearchDetails = (page: number, data: UnknownRecord, resultCount: number) => ({
	totalItems: numberValue(data["total_results"]) ?? resultCount,
	nextPage: page < (numberValue(data["total_pages"]) ?? 1) ? page + 1 : null,
});

export const searchTmdbTitles = (
	host: TmdbHost & Pick<ScriptHost, "getUserSettings">,
	input: YearSearchInput,
	path: string,
	keys: { readonly date: string; readonly title: string; readonly yearFilter: string },
) =>
	Effect.gen(function* () {
		const access = yield* getTmdbAccess(host);
		const allowNsfw = yield* searchesAdultTitles(host, input);
		const data = yield* tmdbGet(
			host,
			path,
			{
				language: "en-US",
				query: input.query,
				page: String(input.page),
				include_adult: allowNsfw ? "true" : "false",
				...(input.year === null ? {} : { [keys.yearFilter]: String(input.year) }),
			},
			access,
		);
		const results = recordsValue(data["results"]);
		const items = results
			.flatMap((result) => {
				const id = numberValue(result["id"]);
				const title = stringValue(result[keys.title]);
				if (id === null || !title) {
					return [];
				}
				const image = getImageUrl(result["poster_path"]);
				const publishYear = parsePublishYear(result[keys.date]);
				return [
					searchItem({
						title,
						imageUrl: image,
						metadata: [publishYear],
						description: result["overview"],
						externalId: String(Math.trunc(id)),
					}),
				];
			})
			.slice(0, input.pageSize);
		return { items, details: tmdbSearchDetails(input.page, data, results.length) };
	});

export const resolveTmdbImdbId = (
	host: TmdbHost,
	input: ProviderResolveInput,
	kind: "show" | "movie",
	results: "tv_results" | "movie_results",
) =>
	Effect.gen(function* () {
		if (input.identifierType !== "imdb") {
			return yield* new MediaSandboxError({
				message: `TMDB ${kind} resolve supports only imdb identifiers`,
			});
		}
		const access = yield* getTmdbAccess(host);
		const payload = yield* tmdbGet(
			host,
			`/find/${encodeURIComponent(input.value)}`,
			{ external_source: "imdb_id" },
			access,
		);
		const [firstResult] = recordsValue(payload[results]);
		const id = numberValue(firstResult?.["id"]);
		return { externalId: id === null ? null : String(Math.trunc(id)) };
	});
