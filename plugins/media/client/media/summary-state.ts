import type { Formatters, RyotQueryResult } from "@ryot-io/plugin-client-sdk/react";
import { assetKey } from "@ryot-io/plugin-client-sdk/react";
import type { DisplayText } from "@ryot-io/plugin-kit/messages";
import type { SelectedRow } from "@ryot-io/plugin-kit/ryotql";
import type { EntityArtworkShape } from "@ryot-io/plugin-kit/schema";
import { formatClock, formatDuration } from "@ryot-io/plugin-ui-sdk";

import type { MediaProgress } from "../../shared/consumption";
import type { EntityAssetFields } from "../../shared/entity-selections";
import type {
	EpisodicLifecycleState,
	MediaLifecycleState,
} from "../../shared/lifecycle-expressions";
import type {
	MediaEntitySummarySelection,
	MediaGenresList,
	MediaSummarySelection,
} from "../../shared/media-recipes";
import type { CountKind, MediaCopy, MediaText } from "../messages";
import type { MediaActivityLogger } from "./activity-log/state";
import type { MarkableTitle } from "./activity-log/title-mark";
import { classifyRyotQueryResult, type MappedRyotQueryState } from "./query-state";

export type MediaSummaryFields = SelectedRow<MediaSummarySelection>;

export type MediaSummaryUnavailableReason = "missing" | "unsupported";

export type MediaSummaryLink = { readonly href: string; readonly label: string };

export type MediaEntitySummaryValue = MediaEntitySummaryFields & {
	readonly collections: MediaCollectionList;
};

export type MediaSummaryArtwork = {
	readonly aspect: EntityArtworkShape;
	readonly fit?: "cover" | "contain" | undefined;
};

export type MediaCollectionList = {
	readonly items: readonly unknown[];
	readonly pageInfo: { readonly hasMore: boolean };
};

export type MediaSummaryValue = MediaSummaryFields & {
	readonly genres: MediaGenresList;
	readonly collections: MediaCollectionList;
};

export type MediaSummaryFact = {
	readonly label: string;
	readonly value: string;
	readonly inline?: boolean;
	readonly suffix?: string | undefined;
};

export type MediaSummaryState<Summary> = MappedRyotQueryState<
	| { readonly status: "ready"; readonly summary: Summary }
	| { readonly status: "unavailable"; readonly reason: MediaSummaryUnavailableReason }
>;

type MediaEntitySummaryFields = SelectedRow<MediaEntitySummarySelection>;

export const mediaSourceLinks = (
	{ text, display }: MediaCopy,
	entity: {
		readonly sourceUrl: null | string;
		readonly providerName: null | DisplayText;
		readonly website?: null | string | undefined;
	},
): readonly MediaSummaryLink[] =>
	[
		{ href: entity.website ?? null, label: text("property.website") },
		{
			href: entity.sourceUrl,
			label:
				entity.providerName === null
					? text("source.page")
					: text("source.provider-page", { provider: display(entity.providerName) }),
		},
	].flatMap(({ href, label }) =>
		href !== null && /^https?:\/\//i.test(href) ? [{ href, label }] : [],
	);

export type MediaStatusTone = "danger" | "neutral" | "success" | "warning";

export type MediaSummaryHeaderDetail = {
	/** The tags are still being fetched, so the header holds their line. */
	readonly tagsPending?: boolean;
	readonly tags: readonly string[];
	readonly userRating?: null | number;
	readonly rail: MediaStatusRailConfig;
	readonly links: readonly MediaSummaryLink[];
	readonly facts: readonly MediaSummaryFact[];
	readonly identityDetail: string | undefined;
};

export type MediaStatusRailConfig = {
	readonly ownable?: boolean | undefined;
	/** What the title's marks are worked out from; set with `logActivity`. */
	readonly markable?: undefined | MarkableTitle;
	readonly logActivity: undefined | MediaActivityLogger;
	readonly status?:
		| undefined
		| {
				readonly label: string;
				readonly tone: MediaStatusTone;
				readonly progress: undefined | MediaProgress;
		  };
};

const RATING_SUFFIX = " / 100";

export const awaitsLocalizedArtwork = (
	media: Pick<MediaEntitySummaryFields, "translationStatus">,
) =>
	media.translationStatus.availability === "missing" &&
	media.translationStatus.state !== "failed" &&
	media.translationStatus.state !== "cancelled";

export const awaitsGenres = (
	media: Pick<MediaSummaryValue, "genres" | "restriction" | "relatedPopulationStatus">,
) =>
	media.restriction === null &&
	media.genres.items.length === 0 &&
	(media.relatedPopulationStatus.availability === "missing" ||
		media.relatedPopulationStatus.availability === "partial") &&
	media.relatedPopulationStatus.state !== "failed" &&
	media.relatedPopulationStatus.state !== "cancelled";

export const mediaSummaryArtworkAsset = (
	media: Pick<MediaEntitySummaryFields, "image" | "translationStatus">,
) => (awaitsLocalizedArtwork(media) ? undefined : (media.image ?? undefined));

type PreviewArtwork = Pick<
	MediaEntitySummaryFields,
	| "image"
	| "firstPreviewImage"
	| "translationStatus"
	| "secondPreviewImage"
	| "backdropPreviewImage"
>;

export const mediaGalleryPreview = (media: PreviewArtwork) => {
	const primary = mediaSummaryArtworkAsset(media) ?? null;
	const images = [media.backdropPreviewImage, media.firstPreviewImage, media.secondPreviewImage];
	return [
		...new Map(
			images.flatMap((image) => {
				const art = image?.purpose === media.image?.purpose ? primary : image;
				return art === null ? [] : [[assetKey(art), art]];
			}),
		).values(),
	];
};

export const mediaHasUnfetchedImages = ({ assetStatus }: EntityAssetFields) =>
	assetStatus.availability === "missing" || assetStatus.availability === "partial";

export const mediaReleaseLabel = (media: {
	readonly publishDate: null | string;
	readonly publishYear: null | number;
}) => (media.publishYear === null ? (media.publishDate ?? undefined) : String(media.publishYear));

const mediaRatingLabel = (
	formatters: Formatters,
	media: { readonly providerRating: null | number },
) =>
	media.providerRating === null
		? undefined
		: formatters.number({ maximumFractionDigits: 2 }).format(media.providerRating);

const mediaRatingFact = (
	{ text, display, formatters }: MediaCopy,
	media: { readonly providerRating: null | number; readonly providerName: null | DisplayText },
): undefined | MediaSummaryFact => {
	const value = mediaRatingLabel(formatters, media);
	return value === undefined
		? undefined
		: {
				value,
				suffix: RATING_SUFFIX,
				label:
					media.providerName === null
						? text("property.provider-rating")
						: text("summary.rating-from", { provider: display(media.providerName) }),
			};
};

export const mediaSummaryStateMapper = <
	Data extends { readonly entitySchemaSlug: null | string },
	Summary,
>(
	select: (value: Data) => null | Summary,
) => ({
	loading: (text: MediaText) => ({ title: text("summary.loading-title") }),
	summaryError: (text: MediaText) => ({ title: text("summary.error-load-title") }),
	summaryUnavailable: (text: MediaText, reason: MediaSummaryUnavailableReason) => ({
		title: text("summary.unavailable-title"),
		detail:
			reason === "missing"
				? text("summary.unavailable-missing")
				: text("summary.unavailable-unsupported"),
	}),
	mapSummary: (result: RyotQueryResult<Data>): MediaSummaryState<Summary> => {
		const state = classifyRyotQueryResult(result);
		if (state.status !== "ready") {
			return state;
		}
		const summary = select(state.value);
		if (summary === null) {
			return {
				status: "unavailable",
				reason: state.value.entitySchemaSlug === null ? "missing" : "unsupported",
			};
		}
		return { summary, status: "ready" };
	},
});

export const mediaFlatLifecycleLabel = (text: MediaText, state: MediaLifecycleState) =>
	text("summary.lifecycle", { state });

export const mediaEpisodicLifecycleLabel = (text: MediaText, state: EpisodicLifecycleState) =>
	text("summary.lifecycle", { state });

const MEDIA_LIFECYCLE_TONES: Record<EpisodicLifecycleState, MediaStatusTone> = {
	dropped: "danger",
	backlog: "neutral",
	on_hold: "warning",
	complete: "success",
	untracked: "neutral",
	caught_up: "success",
	in_progress: "neutral",
};

const mediaProductionStatusFact = (
	text: MediaText,
	media: { readonly productionStatus: null | string },
): undefined | MediaSummaryFact =>
	media.productionStatus === null
		? undefined
		: { value: media.productionStatus, label: text("property.production-status") };

export const mediaCountLabel = (text: MediaText, count: number, kind: CountKind) =>
	text("count.value", { kind, count });

export const mediaCountFact = (
	text: MediaText,
	count: null | number,
	kind: CountKind,
): undefined | MediaSummaryFact =>
	count === null
		? undefined
		: {
				inline: true,
				value: mediaCountLabel(text, count, kind),
				label: text("count.fact-label", { kind, count }),
			};

export const explicitLanguageLabel = (text: MediaText, explicitLanguage: null | boolean) =>
	explicitLanguage === true ? [text("label.explicit")] : [];

export const explicitLanguageFact = (
	text: MediaText,
	explicitLanguage: null | boolean,
): undefined | MediaSummaryFact =>
	explicitLanguage === true
		? { inline: true, value: text("label.explicit"), label: text("property.explicit-language") }
		: undefined;

/** Episode progress over the aired set, e.g. "10 of 10 complete, 3 upcoming". */
export const mediaEpisodicAiredLabel = (
	text: MediaText,
	counts: { readonly aired: number; readonly watched: number; readonly upcoming: number },
) => {
	if (counts.aired === 0) {
		return counts.upcoming === 0 ? undefined : text("summary.upcoming", { count: counts.upcoming });
	}
	return counts.upcoming === 0
		? text("summary.aired-complete", { aired: counts.aired, watched: counts.watched })
		: text("summary.aired-complete-upcoming", {
				aired: counts.aired,
				watched: counts.watched,
				upcoming: counts.upcoming,
			});
};

export const mediaEpisodicAiredFact = (
	text: MediaText,
	summary: {
		readonly airedEpisodes: number;
		readonly watchedEpisodes: number;
		readonly upcomingEpisodes: number;
	},
): undefined | MediaSummaryFact => {
	const value = mediaEpisodicAiredLabel(text, {
		aired: summary.airedEpisodes,
		watched: summary.watchedEpisodes,
		upcoming: summary.upcomingEpisodes,
	});
	return value === undefined
		? undefined
		: { value, inline: true, label: text("primitives.progress") };
};

export const mediaCountLabels = (text: MediaText, count: null | number, kind: CountKind) =>
	count === null ? [] : [mediaCountLabel(text, count, kind)];

export const mediaLanguageFact = (
	{ text, formatters }: MediaCopy,
	code: null | string,
): undefined | MediaSummaryFact => {
	const value =
		code === null
			? undefined
			: formatters.displayNames({ type: "language", fallback: "none" }).of(code);
	return value === undefined ? undefined : { value, label: text("property.original-language") };
};

export const mediaDurationFact = (
	{ formatters }: MediaCopy,
	duration: null | number,
	label: string,
) =>
	duration === null
		? undefined
		: { label, inline: true, value: formatDuration(formatters, duration * 60, "minute") };

/** The length of a recording, which is stored in seconds. */
export const mediaLengthFact = ({ text }: MediaCopy, seconds: null | number) =>
	seconds === null
		? undefined
		: { inline: true, label: text("fact.length"), value: formatClock(seconds) };

export const mediaLengthLabels = (seconds: null | number) =>
	seconds === null ? [] : [formatClock(seconds)];

export const mediaDurationLabels = (formatters: Formatters, duration: null | number) =>
	duration === null ? [] : [formatDuration(formatters, duration * 60, "minute")];

export const mediaCollectionsLabel = (
	{ text }: MediaCopy,
	{ items, pageInfo }: MediaCollectionList,
) => {
	if (items.length === 0) {
		return undefined;
	}
	return pageInfo.hasMore
		? text("collections.more", { count: items.length })
		: text("collections.count", { count: items.length });
};

const mediaOwnedFact = ({ text }: MediaCopy): MediaSummaryFact => ({
	inline: true,
	label: text("property.owned"),
	value: text("property.owned"),
});

/** The media header: rating first and production status last around the descriptor's facts, genres as tags. */
export const mediaSummaryHeaderDetail =
	<Summary extends MediaSummaryValue & { readonly state: EpisodicLifecycleState }>(input: {
		readonly logActivity: MediaActivityLogger;
		readonly progress?: undefined | ((summary: Summary) => undefined | MediaProgress);
		readonly facts: (summary: Summary, copy: MediaCopy) => readonly MediaSummaryFact[];
		readonly links?:
			undefined | ((copy: MediaCopy, summary: Summary) => readonly MediaSummaryLink[]);
	}) =>
	(summary: Summary, copy: MediaCopy): MediaSummaryHeaderDetail => ({
		userRating: summary.userRating,
		tagsPending: awaitsGenres(summary),
		links: input.links?.(copy, summary) ?? [],
		identityDetail: mediaReleaseLabel(summary),
		tags: summary.genres.items.map(({ name }) => name),
		facts: [
			mediaRatingFact(copy, summary),
			...input.facts(summary, copy),
			mediaProductionStatusFact(copy.text, summary),
			summary.owned ? mediaOwnedFact(copy) : undefined,
		].filter((fact) => fact !== undefined),
		rail: {
			ownable: true,
			markable: summary,
			logActivity: input.logActivity,
			status: {
				progress: input.progress?.(summary),
				tone: MEDIA_LIFECYCLE_TONES[summary.state],
				label: mediaEpisodicLifecycleLabel(copy.text, summary.state),
			},
		},
	});
