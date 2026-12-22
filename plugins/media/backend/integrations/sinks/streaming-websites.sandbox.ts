import { BrowserDelivery, type BrowserObservation } from "@ryot-io/plugin-backend-sdk/browser";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { resolvedMediaRef } from "../../imports/source-helpers";
import { StreamingSubject } from "../../lib/streaming-subject";
import { captureIntegrationRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { emptyResult, progressPercent, progressResult, showEpisodeRef, SinkInput } from "../shared";

const definitionSlug = "integration.streaming-websites";

const siteNames = new Map([
	["hbo.com", "hbo"],
	["max.com", "max"],
	["youtu.be", "youtube"],
	["youtube.com", "youtube"],
]);

const siteName = (url: string) => {
	const domain = new URL(url).hostname.split(".").slice(-2);
	return siteNames.get(domain.join(".")) ?? domain[0] ?? "browser";
};

const decodeDelivery = Schema.decodeEffect(Schema.fromJsonString(BrowserDelivery));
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
	const unresolvedEpisode =
		subject.lot === "show" ? showEpisodeRef(subject.season, subject.episode) : undefined;
	return progressResult({
		progressPercent: percent,
		occurredAt: observation.observedAt,
		consumedOn: [siteName(observation.page.url)],
		...(unresolvedEpisode ? { unresolvedEpisode } : {}),
		entityRef: resolvedMediaRef(subject.lot, "tmdb", subject.identifier, subject.identifier),
	}).entityGroups;
});

export default defineOperation({
	input: SinkInput,
	slug: definitionSlug,
	name: "Streaming websites sink",
	output: IntegrationArtifactOutput,
	run: (input) =>
		Effect.gen(function* () {
			if ("ingestionConfirmation" in input) {
				return emptyResult();
			}
			const { observations } = yield* decodeDelivery(input.rawBody);
			const groups = yield* Effect.forEach(observations, watched);
			return {
				failures: [],
				entityGroups: groups.flatMap((group, itemIndex) =>
					group.map((entry) => ({ ...entry, itemIndex })),
				),
			};
		}).pipe(
			Effect.flatMap((result) => captureIntegrationRecords(definitionSlug, result)),
			Effect.map((output) => ({ output })),
		),
});
