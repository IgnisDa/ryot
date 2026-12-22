import { executionStartedAt, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { readWebhookDelivery } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { resolvedMediaRef } from "../../imports/source-helpers";
import { getTmdbAccessToken } from "../../lib/vendors/tmdb";
import { captureSinkRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import {
	emptyResult,
	failureResult,
	jsonRecord,
	progressPercent,
	progressResult,
	showEpisodeRef,
	SinkInput,
	textValue,
} from "../shared";
import { searchTmdbShow, type TmdbEpisode } from "./tmdb-episode";

const definitionSlug = "integration.plex-sink";

const multipartPayload = (rawBody: string, contentType: string) => {
	if (contentType.split(";")[0]?.trim().toLowerCase() !== "multipart/form-data") {
		return rawBody;
	}
	const boundary = contentType
		.match(/boundary=(?:"([^"]+)"|([^;]+))/i)
		?.slice(1)
		.find(Boolean)
		?.trim();
	if (!boundary) {
		return null;
	}
	for (const section of rawBody.split(`--${boundary}`)) {
		const [headers, ...parts] = section.split(/\r?\n\r?\n/);
		if (headers?.includes('name="payload"')) {
			return parts
				.join("\n\n")
				.replace(/\r?\n--$/, "")
				.trim();
		}
	}
	return null;
};
const showLookupCacheTtlSeconds = 24 * 60 * 60;

const findTmdbShow = Effect.fnUntraced(function* (
	host: Pick<
		ScriptHost,
		"httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig" | "getCurrentIntegration"
	>,
	episode: TmdbEpisode,
) {
	const cacheKey = `tmdb-episode-show:${episode.episodeId}`;
	const cached = asRecord(
		yield* host.getCachedValue(cacheKey).pipe(Effect.orElseSucceed(() => null)),
	);
	if (cached) {
		return typeof cached["showId"] === "string" ? cached["showId"] : null;
	}
	const token = yield* getTmdbAccessToken(host);
	const showId = yield* searchTmdbShow(host, token, episode);
	yield* host.setCachedValue(cacheKey, { showId }, showLookupCacheTtlSeconds).pipe(Effect.ignore);
	return showId;
});

export default defineOperation({
	input: SinkInput,
	name: "Plex sink",
	slug: definitionSlug,
	output: IntegrationArtifactOutput,
	run: (input, host, execution) =>
		captureSinkRecords(
			definitionSlug,
			input,
			Effect.gen(function* () {
				const delivery = yield* readWebhookDelivery;
				const occurredAt = yield* executionStartedAt(execution);
				const integration = yield* host.getCurrentIntegration();
				const body = multipartPayload(delivery.rawBody, delivery.contentType);
				if (body === null) {
					return failureResult(
						catalogMessage("integration.webhook.invalid-payload", { provider: "Plex" }),
					);
				}
				const payload = yield* Effect.try({
					try: () => jsonRecord(body),
					catch: () =>
						failureResult(
							catalogMessage("integration.webhook.invalid-payload", { provider: "Plex" }),
						),
				}).pipe(Effect.result);
				if (payload._tag === "Failure") {
					return payload.failure;
				}
				const metadata = asRecord(payload.success["Metadata"]);
				if (!metadata) {
					return failureResult(
						catalogMessage("integration.webhook.invalid-payload", { provider: "Plex" }),
					);
				}
				const parsed = yield* Effect.try({
					catch: () =>
						failureResult(
							catalogMessage("integration.webhook.invalid-payload", { provider: "Plex" }),
						),
					try: () => {
						const settings = asRecord(integration.providerSpecifics);
						const username =
							typeof settings?.["username"] === "string" ? settings["username"].trim() : "";
						if (username && asRecord(payload.success["Account"])?.["title"] !== username) {
							return emptyResult();
						}
						const eventName = textValue(payload.success["event"]);
						if (!eventName) {
							return failureResult(
								catalogMessage("integration.webhook.invalid-payload", { provider: "Plex" }),
							);
						}
						const event = eventName.toLowerCase().replace(/^media\./, "");
						if (!["play", "stop", "pause", "resume", "scrobble"].includes(event)) {
							return emptyResult();
						}
						if (metadata["viewOffset"] == null && !["play", "scrobble"].includes(event)) {
							return emptyResult();
						}
						let lot: null | "show" | "movie" = null;
						if (metadata["type"] === "episode" || metadata["librarySectionType"] === "show") {
							lot = "show";
						}
						if (metadata["type"] === "movie" || metadata["librarySectionType"] === "movie") {
							lot = "movie";
						}
						if (!lot) {
							return failureResult(
								catalogMessage("integration.webhook.unsupported-media", { provider: "Plex" }),
							);
						}
						let percent = progressPercent(
							Number(metadata["viewOffset"]),
							Number(metadata["duration"]),
						);
						if (event === "scrobble") {
							percent = 100;
						} else if (event === "play" && metadata["viewOffset"] == null) {
							percent = 0;
						}
						if (percent === undefined) {
							return failureResult(
								catalogMessage("integration.webhook.missing-timing", { provider: "Plex" }),
							);
						}
						const guids = Array.isArray(metadata["Guid"])
							? metadata["Guid"].flatMap((value) => {
									const guid = typeof value === "string" ? value : asRecord(value)?.["id"];
									return typeof guid === "string" ? [guid] : [];
								})
							: [];
						const guidId = (prefix: string) =>
							guids
								.map((guid) => guid.match(new RegExp(`^${prefix}://(\\w+)`, "i"))?.[1])
								.find(Boolean);
						const id = guidId("tmdb") ?? textValue(metadata["Provider_tmdb"]);
						if (!id) {
							return failureResult(
								catalogMessage("integration.webhook.missing-identifier", {
									provider: "Plex",
									database: "TMDB",
								}),
							);
						}
						const label = textValue(metadata["title"]) ?? id;
						if (lot === "movie") {
							return { id, lot, label, percent };
						}
						const locator = showEpisodeRef(
							Number(metadata["parentIndex"]),
							Number(metadata["index"]),
						);
						if (!locator) {
							return failureResult(
								catalogMessage("integration.webhook.missing-episode", { provider: "Plex" }),
							);
						}
						const seriesName = textValue(metadata["grandparentTitle"]);
						const externalIds = (
							[
								["imdb", "imdb_id"],
								["tvdb", "tvdb_id"],
							] as const
						).flatMap(([prefix, source]) => {
							const externalId = guidId(prefix);
							return externalId ? [[externalId, source] as const] : [];
						});
						return {
							lot,
							percent,
							locator,
							label: seriesName ?? label,
							episode: {
								seriesName,
								externalIds,
								episodeId: id,
								seasonNumber: locator.seasonNumber,
							},
						};
					},
				}).pipe(Effect.catch(Effect.succeed));
				if ("entityGroups" in parsed) {
					return parsed;
				}
				if (parsed.lot === "movie") {
					return progressResult({
						occurredAt,
						consumedOn: ["Plex"],
						progressPercent: parsed.percent,
						entityRef: resolvedMediaRef("movie", "tmdb", parsed.id, parsed.label),
					});
				}
				const { label, episode, locator, percent } = parsed;
				return yield* findTmdbShow(host, episode).pipe(
					Effect.map((showId) =>
						showId
							? progressResult({
									occurredAt,
									consumedOn: ["Plex"],
									progressPercent: percent,
									unresolvedEpisode: locator,
									entityRef: resolvedMediaRef("show", "tmdb", showId, label),
								})
							: failureResult(
									catalogMessage("integration.webhook.lookup-failed", {
										provider: "Plex",
										database: "TMDB",
									}),
									"provider_resolution",
								),
					),
					Effect.orElseSucceed(() =>
						failureResult(
							catalogMessage("integration.webhook.lookup-failed", {
								provider: "Plex",
								database: "TMDB",
							}),
							"provider_resolution",
						),
					),
				);
			}),
		),
});
