import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { musicRecipes } from "../../../shared/music-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityTimeLabel } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import {
	explicitLanguageFact,
	explicitLanguageLabel,
	mediaLengthFact,
	mediaLengthLabels,
	type MediaSummaryFact,
} from "../../media/summary-state";
import type { MediaCopy } from "../../messages";

type MusicSummary = MediaSummaryOf<typeof musicRecipes>;

type MusicPresentation = MediaPresentationDataOf<typeof musicRecipes>;

const NAMED_ARTISTS = 2;

const artistsFact = (music: MusicSummary, copy: MediaCopy): undefined | MediaSummaryFact => {
	const { text, formatters } = copy;
	const names = music.artists.items.map(({ name }) => name);
	if (names.length === 0) {
		return music.byVariousArtists === true
			? {
					inline: true,
					label: text("property.various-artists"),
					value: text("property.various-artists"),
				}
			: undefined;
	}
	const named = names.slice(0, NAMED_ARTISTS);
	return {
		inline: true,
		label: text("music.artists-label"),
		value:
			names.length > named.length
				? text("music.artists-more", { names: formatters.list({ style: "narrow" }).format(named) })
				: formatters.list().format(named),
	};
};

const musicSummaryFacts = (music: MusicSummary, copy: MediaCopy): readonly MediaSummaryFact[] => {
	const { text } = copy;
	return [
		artistsFact(music, copy),
		mediaLengthFact(copy, music.duration),
		explicitLanguageFact(text, music.explicitLanguage),
	].filter((fact) => fact !== undefined);
};

const musicPresentationFacts = (music: MusicPresentation, { text }: MediaCopy) => [
	...mediaLengthLabels(music.duration),
	...explicitLanguageLabel(text, music.explicitLanguage),
];

export const musicSchema = defineFlatMediaSchema({
	recipes: musicRecipes,
	facts: musicSummaryFacts,
	aspect: mediaSchemaAspects.music,
	logActivity: mediaActivityProfiles.music,
	presentationFacts: musicPresentationFacts,
	group: { actionLabel: catalogMessage("group.view-album") },
	activityCopy: (copy) => mediaFlatActivityCopy(copy, mediaActivityProfiles.music),
	measureFigure: { value: mediaActivityTimeLabel, label: catalogMessage("activity.figure-time") },
	creditCopy: {
		companies: catalogMessage("credits.labels"),
		notice: catalogMessage("credits.notice.music"),
		people: catalogMessage("credits.artists-credits"),
	},
});

export default musicSchema.page;
