import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import type { MediaCreatorCreditSlug } from "../../shared/media-schema-slugs";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaSchemaAspects } from "../../shared/schema-aspects";
import type { MediaCreditSection } from "../media/credit-rails";
import { type MediaCreditLines, mediaCreditLines } from "../media/credits";
import { mediaDateLabel } from "../media/date";
import { mediaLengthLabels } from "../media/summary-state";
import { mediaMetadata } from "../messages";

const CREDIT_SECTION_TITLES: Record<MediaCreatorCreditSlug, LocalMessage> = {
	book: catalogMessage("credits.section.book"),
	show: catalogMessage("credits.section.show"),
	movie: catalogMessage("credits.section.movie"),
	music: catalogMessage("credits.section.music"),
	video: catalogMessage("credits.section.video"),
	anime: catalogMessage("entity-schema.anime.name"),
	manga: catalogMessage("entity-schema.manga.name"),
	podcast: catalogMessage("credits.section.podcast"),
	audiobook: catalogMessage("credits.section.audiobook"),
	"comic-book": catalogMessage("credits.section.comic-book"),
	"video-game": catalogMessage("credits.section.video-game"),
	"music-group": catalogMessage("credits.section.music-group"),
	"visual-novel": catalogMessage("credits.section.visual-novel"),
	"video-game-group": catalogMessage("credits.section.video-game-group"),
};

const CREDIT_SECTION_ORDER = [
	"movie",
	"show",
	"video",
	"anime",
	"book",
	"comic-book",
	"manga",
	"visual-novel",
	"video-game",
	"video-game-group",
	"music-group",
	"music",
	"audiobook",
	"podcast",
] as const satisfies readonly MediaCreatorCreditSlug[];

const exhaustiveCreditSectionOrder: [
	Exclude<MediaCreatorCreditSlug, (typeof CREDIT_SECTION_ORDER)[number]>,
] extends [never]
	? typeof CREDIT_SECTION_ORDER
	: never = CREDIT_SECTION_ORDER;

/** A channel makes all of its videos, so a video shows when it came out and its length instead. */
const videoLines: MediaCreditLines = (copy, credit) => [
	mediaMetadata(copy.t, [
		credit.publishDate == null ? undefined : mediaDateLabel(copy.formatters, credit.publishDate),
		...mediaLengthLabels(credit.duration ?? null),
	]) || undefined,
	...mediaCreditLines(copy, {
		...credit,
		roleCodes: credit.roleCodes?.filter((role) => role !== "creator") ?? null,
	}),
];

export const creatorCreditSections: readonly MediaCreditSection<MediaCreatorCreditSlug>[] =
	exhaustiveCreditSectionOrder.map((slug) => ({
		slug,
		aspect: mediaSchemaAspects[slug],
		title: CREDIT_SECTION_TITLES[slug],
		lines: slug === "video" ? videoLines : undefined,
	}));
