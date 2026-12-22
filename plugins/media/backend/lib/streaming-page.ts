import type { BrowserPage } from "@ryot-io/plugin-backend-sdk/browser";
import { asArray, asRecord, stringValue } from "@ryot-io/plugin-backend-sdk/wire";

import { extractMetadataLookupSeasonEpisode } from "./title-parsing";

export type StreamingTitle = {
	readonly title: string;
	readonly episode?: Episode | undefined;
	readonly entitySchemaSlug?: "show" | "movie" | undefined;
};

type Work = Readonly<Record<string, unknown>>;

type Episode = { readonly season: number; readonly episode: number };

const typesOf = (work: Work) =>
	[work["@type"], ...asArray(work["@type"])].flatMap((type) =>
		typeof type === "string" ? [type.replace(/^https?:\/\/schema\.org\//, "")] : [],
	);

const publishedWorks = (value: unknown): readonly Work[] => {
	const items = asArray(value);
	if (items.length > 0) {
		return items.flatMap(publishedWorks);
	}
	const work = asRecord(value);
	return work === null
		? []
		: [work, ...publishedWorks(work["@graph"]), ...publishedWorks(work["mainEntity"])];
};

const wholeNumber = (value: unknown) => {
	const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	return typeof number === "number" && Number.isInteger(number) && number >= 0 ? number : undefined;
};

const titleWithYear = (work: Work) => {
	const name = stringValue(work["name"]);
	const year = stringValue(work["datePublished"] ?? work["startDate"])?.match(/^\d{4}/)?.[0];
	return name === null || year === undefined ? name : `${name} (${year})`;
};

const publishedEpisode = (work: Work): undefined | StreamingTitle => {
	const season = asRecord(work["partOfSeason"]);
	const title = stringValue(
		asRecord(work["partOfSeries"] ?? work["partOfTVSeries"] ?? season?.["partOfSeries"])?.["name"],
	);
	const seasonNumber = wholeNumber(season?.["seasonNumber"]);
	const episodeNumber = wholeNumber(work["episodeNumber"]);
	return title === null
		? undefined
		: {
				title,
				entitySchemaSlug: "show",
				episode:
					seasonNumber === undefined || episodeNumber === undefined
						? undefined
						: { season: seasonNumber, episode: episodeNumber },
			};
};

/** What the page says it plays. A page that lists several works of one kind says nothing about it. */
const publishedTitle = (structuredData: unknown): undefined | StreamingTitle => {
	const works = publishedWorks(structuredData);
	const ofType = (type: string) => works.filter((work) => typesOf(work).includes(type));
	const [episode, anotherEpisode] = ofType("TVEpisode");
	if (episode && !anotherEpisode) {
		return publishedEpisode(episode);
	}
	for (const [type, entitySchemaSlug] of [
		["TVSeries", "show"],
		["Movie", "movie"],
	] as const) {
		const [work, another] = ofType(type);
		const title = work && !another ? titleWithYear(work) : null;
		if (title !== null) {
			return { title, entitySchemaSlug };
		}
	}
	return undefined;
};

/** The titles a page may be playing, most reliable first. */
export const streamingTitles = (page: BrowserPage): readonly StreamingTitle[] => {
	const texts = [page.headings?.[0], page.title].filter((text) => text !== undefined);
	const episode = texts.map(extractMetadataLookupSeasonEpisode).find((found) => found);
	const published = publishedTitle(page.structuredData);
	return [...(published ? [published] : []), ...texts.map((title) => ({ title }))].map(
		(candidate: StreamingTitle) =>
			Object.assign({}, candidate, { episode: candidate.episode ?? episode }),
	);
};
