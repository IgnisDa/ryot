import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { musicRecipes } from "../../../shared/music-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityLogger } from "../../media/activity-log/state";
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

const musicSummaryFacts = (music: MusicSummary, copy: MediaCopy): readonly MediaSummaryFact[] => {
	const { text } = copy;
	return [
		mediaLengthFact(copy, music.duration),
		explicitLanguageFact(text, music.explicitLanguage),
		music.byVariousArtists === true
			? {
					inline: true,
					label: text("property.various-artists"),
					value: text("property.various-artists"),
				}
			: undefined,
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
	presentationFacts: musicPresentationFacts,
	group: { actionLabel: catalogMessage("group.view-album") },
	logActivity: mediaActivityLogger("music", { kind: "music", verb: "listen" }),
	activityCopy: (copy) => mediaFlatActivityCopy(copy, { kind: "music", verb: "listen" }),
	measureFigure: { value: mediaActivityTimeLabel, label: catalogMessage("activity.figure-time") },
	creditCopy: {
		companies: catalogMessage("credits.labels"),
		notice: catalogMessage("credits.notice.music"),
		people: catalogMessage("credits.artists-credits"),
	},
});

export default musicSchema.page;
