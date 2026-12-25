import type { HistorySentence } from "@ryot-io/plugin-kit/manifest";

import { type ActivityVerb, mediaActivityVerb } from "../../shared/media-activity-profiles";
import { catalogRowText } from "../../shared/messages.generated";

const position = { event: "position.position" } as const;

const reached = (verb: ActivityVerb, unit: string | undefined): readonly HistorySentence[] => {
	if (unit === undefined) {
		return [];
	}
	if (unit === "minutes") {
		return [
			catalogRowText("event-schema.progress.sentence-time", {
				verb: { text: verb },
				hours: { ...position, amount: "hours-of-minutes" },
				minutes: { ...position, amount: "minutes-of-minutes" },
			}),
		];
	}
	return [
		catalogRowText("event-schema.progress.sentence-position", {
			position,
			unit: { event: "position.unit" },
		}),
	];
};

export const progressSentences = (
	entitySchemaSlug: string | undefined,
	units: undefined | readonly string[],
): readonly HistorySentence[] => {
	const verb = mediaActivityVerb(entitySchemaSlug);
	return [
		...reached(verb, units?.[0]),
		catalogRowText("event-schema.progress.sentence-percent", {
			verb: { text: verb },
			percent: { amount: "percent", event: "progressPercent" },
		}),
	];
};

export const completionSentences = (
	entitySchemaSlug: string | undefined,
): readonly HistorySentence[] => {
	const sentence = catalogRowText("event-schema.complete.sentence", {
		verb: { text: mediaActivityVerb(entitySchemaSlug) },
	});
	if (entitySchemaSlug === "podcast-episode") {
		return [
			catalogRowText("event-schema.complete.sentence-podcast", {
				podcast: { partOf: ["podcast-to-podcast-episode"] },
			}),
			sentence,
		];
	}
	const numbers = { season: { entity: "seasonNumber" }, episode: { entity: "episodeNumber" } };
	return entitySchemaSlug === "show-episode"
		? [
				catalogRowText("event-schema.complete.sentence-show", {
					...numbers,
					show: { partOf: ["show-season-to-show-episode", "show-to-show-season"] },
				}),
				catalogRowText("event-schema.complete.sentence-episode", numbers),
			]
		: [sentence];
};
