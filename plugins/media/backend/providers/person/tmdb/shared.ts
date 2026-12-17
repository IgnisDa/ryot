import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { searchesAdultTitles } from "../../../lib/host";
import { normalizePlainDescription } from "../../../lib/plain-description";
import { recordsValue, type UnknownRecord } from "../../../lib/records";
import {
	createRoleAccumulator,
	type CreditRole,
	creditRoleProperties,
} from "../../../lib/role-accumulator";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	firstTranslationValue,
	getLocalizedTmdbArtwork,
	getTmdbAccessToken,
	orderedTranslationCandidates,
	parseTranslationLanguage,
	tmdbGet,
	tmdbSearchDetails,
} from "../../../lib/vendors/tmdb";
import { getImageUrl, tmdbArtwork } from "../../../lib/vendors/tmdb-artwork";

export const search = defineProviderOperation("search", (input, host) =>
	getTmdbAccessToken(host).pipe(
		Effect.flatMap((token) =>
			searchesAdultTitles(host, input).pipe(
				Effect.flatMap((allowNsfw) =>
					tmdbGet(
						host,
						"/search/person",
						{
							language: "en-US",
							query: input.query,
							page: String(input.page),
							include_adult: allowNsfw ? "true" : "false",
						},
						token,
					),
				),
			),
		),
		Effect.map((data) => {
			const results = recordsValue(data["results"]);
			const items = results
				.flatMap((person) => {
					const id = numberValue(person["id"]);
					const name = stringValue(person["name"]);
					if (id === null || !name) {
						return [];
					}
					const image = getImageUrl(person["profile_path"], "profile");
					return [
						{
							title: name,
							externalId: String(Math.trunc(id)),
							...(image === null ? {} : { imageUrl: image }),
						},
					];
				})
				.slice(0, input.pageSize);
			return { items, details: tmdbSearchDetails(input.page, data, results.length) };
		}),
	),
);

const collectCredits = (combinedCredits: UnknownRecord) => {
	const related = createRoleAccumulator();
	const addMedia = (
		media: UnknownRecord,
		character: null | string,
		creditKind: "cast" | "crew",
	) => {
		const id = numberValue(media["id"]);
		const mediaType = stringValue(media["media_type"]);
		let providerSlug: null | string = null;
		if (mediaType === "movie") {
			providerSlug = "movie.tmdb";
		} else if (mediaType === "tv") {
			providerSlug = "show.tmdb";
		}
		if (id === null || !providerSlug) {
			return;
		}
		const externalId = String(Math.trunc(id));
		const job = stringValue(media["job"]);
		let role: null | CreditRole = null;
		if (creditKind === "cast") {
			role = { code: "actor" };
		} else if (job !== null) {
			role = { name: job };
		}
		const department = creditKind === "cast" ? "Acting" : stringValue(media["department"]);
		const normalizedCharacter = stringValue(character);
		const order = numberValue(media["order"]);
		related.add({
			externalId,
			providerSlug,
			name: stringValue(media["title"]) ?? stringValue(media["name"]) ?? "Loading...",
			relationshipProperties: {
				...creditRoleProperties(role),
				...(normalizedCharacter === null ? {} : { character: normalizedCharacter }),
				...(order === null ? {} : { order: Math.trunc(order) }),
				creditKinds: [creditKind],
				...(department === null ? {} : { departments: [department] }),
				...(creditKind === "cast" && providerSlug === "movie.tmdb" ? { isGuest: false } : {}),
				...(normalizedCharacter === null
					? {}
					: { isUncredited: /\(uncredited\)\s*$/i.test(normalizedCharacter) }),
			},
		});
	};

	for (const media of recordsValue(combinedCredits["cast"])) {
		addMedia(media, stringValue(media["character"]), "cast");
	}
	for (const media of recordsValue(combinedCredits["crew"])) {
		addMedia(media, null, "crew");
	}
	return related.entities;
};

export const details = defineProviderOperation("details", (input, host) =>
	numericExternalId(input.externalId, "TMDB person").pipe(
		Effect.andThen(getTmdbAccessToken(host)),
		Effect.flatMap((token) =>
			Effect.all(
				[
					tmdbGet(host, `/person/${input.externalId}`, { language: "en" }, token),
					tmdbGet(host, `/person/${input.externalId}/combined_credits`, { language: "en" }, token),
				],
				{ concurrency: "unbounded" },
			),
		),
		Effect.map(([personData, combinedCredits]) => {
			const name = stringValue(personData["name"]);
			if (!name) {
				throw new Error("TMDB returned no name for this person");
			}
			const profile = tmdbArtwork(personData["profile_path"], "profile");
			const genderValue = numberValue(personData["gender"]);
			const genders: Readonly<Record<number, string>> = { 2: "Male", 1: "Female", 3: "Non-Binary" };
			const gender = genderValue === null ? null : (genders[Math.trunc(genderValue)] ?? null);
			const alternateNames = Array.isArray(personData["also_known_as"])
				? personData["also_known_as"].filter(
						(value): value is string => typeof value === "string" && Boolean(value.trim()),
					)
				: [];
			const relatedEntities = collectCredits(combinedCredits);
			return {
				name,
				properties: {
					gender,
					alternateNames,
					website: stringValue(personData["homepage"]),
					images: profile === undefined ? [] : [profile],
					birthDate: stringValue(personData["birthday"]),
					deathDate: stringValue(personData["deathday"]),
					birthPlace: stringValue(personData["place_of_birth"]),
					description: normalizePlainDescription(personData["biography"]),
					sourceUrl: `https://www.themoviedb.org/person/${input.externalId}`,
					sexualContent: typeof personData["adult"] === "boolean" ? personData["adult"] : null,
				},
				relatedEntityGroups: [
					{
						direction: "outgoing" as const,
						synchronization: "additive" as const,
						coverage: { status: "complete" as const },
						relationshipSchemaSlug: "person-to-movie",
						entities: relatedEntities.filter(({ providerSlug }) => providerSlug === "movie.tmdb"),
					},
					{
						direction: "outgoing" as const,
						synchronization: "additive" as const,
						relationshipSchemaSlug: "person-to-show",
						coverage: { status: "complete" as const },
						entities: relatedEntities.filter(({ providerSlug }) => providerSlug === "show.tmdb"),
					},
				],
			};
		}),
	),
);

export const translate = defineProviderOperation("translate", (input, host) => {
	const { region, script, langCode } = parseTranslationLanguage(input.language);
	return numericExternalId(input.externalId, "TMDB person").pipe(
		Effect.andThen(getTmdbAccessToken(host)),
		Effect.flatMap((token) =>
			Effect.all(
				[
					tmdbGet(host, `/person/${input.externalId}/translations`, {}, token),
					tmdbGet(host, `/person/${input.externalId}/images`, {}, token).pipe(
						Effect.orElseSucceed(() => ({})),
					),
				],
				{ concurrency: "unbounded" },
			),
		),
		Effect.map(([translationsData, imagesData]) => {
			const candidates = orderedTranslationCandidates(translationsData, langCode, region, script);
			const name = firstTranslationValue(candidates, (data) => data["name"]);
			const description = normalizePlainDescription(
				firstTranslationValue(candidates, (data) => data["biography"]),
			);
			const image = getLocalizedTmdbArtwork(imagesData, "profiles", langCode, "profile");
			return mediaTranslationResult(name, description, image);
		}),
	);
});
