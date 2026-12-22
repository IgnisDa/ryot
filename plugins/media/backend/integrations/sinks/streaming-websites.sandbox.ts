import {
	type BrowserObservation,
	browserSiteOf,
	readBrowserDelivery,
} from "@ryot-io/plugin-backend-sdk/browser";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { StreamingSubject } from "../../lib/streaming-subject";
import { captureSinkRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { progressPercent, progressResult, showEpisodeRef, SinkInput } from "../shared";

const definitionSlug = "integration.streaming-websites";

const services = [
	["hulu.com", "Hulu"],
	["mubi.com", "MUBI"],
	["max.com", "HBO Max"],
	["hbomax.com", "HBO Max"],
	["netflix.com", "Netflix"],
	["youtube.com", "YouTube"],
	["bbc.co.uk", "BBC iPlayer"],
	["peacocktv.com", "Peacock"],
	["disneyplus.com", "Disney+"],
	["tv.apple.com", "Apple TV+"],
	["crunchyroll.com", "Crunchyroll"],
	["primevideo.com", "Prime Video"],
	["paramountplus.com", "Paramount+"],
] as const;

/** The name of a known service, or the site itself. */
const watchedOn = (url: string) => {
	const site = browserSiteOf(url) ?? url;
	return (
		services.find(([address]) => site === address || site.endsWith(`.${address}`))?.[1] ?? site
	);
};

const decodeSubject = Schema.decodeUnknownEffect(StreamingSubject);

const watched = Effect.fnUntraced(function* (observation: BrowserObservation) {
	if (observation.kind !== "playback") {
		return [];
	}
	const percent = progressPercent(
		observation.positionSeconds,
		observation.durationSeconds ?? undefined,
	);
	if (percent === undefined) {
		return [];
	}
	const subject = yield* decodeSubject(observation.subject);
	return progressResult({
		lot: subject.lot,
		progressPercent: percent,
		externalId: subject.identifier,
		occurredAt: observation.observedAt,
		consumedOn: watchedOn(observation.page.url),
		episode: subject.lot === "show" ? showEpisodeRef(subject.season, subject.episode) : undefined,
	}).entityGroups;
});

export default defineOperation({
	input: SinkInput,
	slug: definitionSlug,
	name: "Streaming websites sink",
	output: IntegrationArtifactOutput,
	run: (input) =>
		captureSinkRecords(
			definitionSlug,
			input,
			Effect.gen(function* () {
				const { observations } = yield* readBrowserDelivery;
				const groups = yield* Effect.forEach(observations, watched);
				return {
					failures: [],
					entityGroups: groups.flatMap((group, itemIndex) =>
						group.map((entry) => ({ ...entry, itemIndex })),
					),
				};
			}),
		),
});
