import { asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { resolvedMediaRef } from "../../imports/source-helpers";
import {
	emptyResult,
	failureResult,
	firstPathText,
	nestedNumber,
	nestedString,
	pathValue,
	progressPercent,
	progressResult,
	showEpisodeRef,
	truthy,
} from "../shared";

const officialJellyfinEvents = new Set([
	"markplayed",
	"playbackstop",
	"playbackstart",
	"playbackprogress",
]);

const jellyfinCompletion = (payload: unknown) => {
	const notificationType = nestedString(payload, ["NotificationType"])?.toLowerCase();
	const event = notificationType ?? nestedString(payload, ["Event"])?.toLowerCase();
	const ignored =
		notificationType === undefined
			? event === "markunplayed"
			: !officialJellyfinEvents.has(notificationType);
	if (ignored) {
		return null;
	}
	return (
		event === "markplayed" ||
		truthy(pathValue(payload, ["PlayedToCompletion"])) ||
		truthy(pathValue(payload, ["Item", "PlayedToCompletion"]))
	);
};

export const parseMediaServer = (
	provider: "Emby" | "Jellyfin",
	rawBody: string,
	integrationSpecifics: unknown,
	occurredAt: string,
	findShow: (
		payload: unknown,
		provider: "tmdb" | "tvdb",
	) => Effect.Effect<string | undefined, { readonly message: string }>,
) =>
	Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(rawBody).pipe(
		Effect.flatMap((payload) =>
			Effect.gen(function* () {
				const completed = provider === "Jellyfin" ? jellyfinCompletion(payload) : false;
				if (completed === null) {
					return emptyResult();
				}
				const itemType = (
					firstPathText(payload, [["ItemType"], ["Item", "Type"]]) ??
					(provider === "Emby"
						? nestedString(payload, ["ItemType", "Type", "MediaType"])
						: undefined)
				)?.toLowerCase();
				let entitySchemaSlug: null | "show" | "movie" = null;
				if (itemType === "movie") {
					entitySchemaSlug = "movie";
				}
				if (itemType === "episode") {
					entitySchemaSlug = "show";
				}
				if (!entitySchemaSlug) {
					return provider === "Jellyfin"
						? emptyResult()
						: failureResult(catalogMessage("integration.webhook.unsupported-media", { provider }));
				}
				const settings = asRecord(integrationSpecifics);
				const configuredUsername =
					typeof settings?.["username"] === "string" ? settings["username"].trim() : "";
				if (provider === "Jellyfin" && configuredUsername) {
					const username = firstPathText(payload, [
						["NotificationUsername"],
						["Username"],
						["User", "Name"],
					]);
					if (username !== configuredUsername) {
						return emptyResult();
					}
				}
				const percent = completed
					? 100
					: progressPercent(
							nestedNumber(
								payload,
								provider === "Jellyfin"
									? ["PlaybackPositionTicks", "PositionTicks"]
									: ["PositionTicks"],
							),
							nestedNumber(payload, ["RunTimeTicks"]),
						);
				if (percent === undefined) {
					return failureResult(catalogMessage("integration.webhook.missing-timing", { provider }));
				}
				const metadataProvider =
					provider === "Jellyfin" && settings?.["metadataProvider"] === "tvdb" ? "tvdb" : "tmdb";
				const id =
					entitySchemaSlug === "show"
						? yield* findShow(payload, metadataProvider).pipe(
								Effect.orElseSucceed(() =>
									failureResult(
										catalogMessage("integration.webhook.lookup-failed", {
											provider,
											database: metadataProvider.toUpperCase(),
										}),
										"provider_resolution",
									),
								),
							)
						: nestedString(payload, [`Provider_${metadataProvider}`, metadataProvider]);
				if (typeof id === "object") {
					return id;
				}
				if (!id) {
					return failureResult(
						provider === "Emby" && entitySchemaSlug === "show"
							? catalogMessage("integration.webhook.lookup-failed", { provider, database: "TMDB" })
							: catalogMessage("integration.webhook.missing-identifier", {
									provider,
									database: metadataProvider.toUpperCase(),
								}),
						entitySchemaSlug === "show" ? "provider_resolution" : "input_transformation",
					);
				}
				const label =
					nestedString(
						payload,
						entitySchemaSlug === "show" ? ["SeriesName", "Name", "Title"] : ["Name", "Title"],
					) ?? id;
				const locator =
					entitySchemaSlug === "show"
						? showEpisodeRef(
								nestedNumber(payload, [
									"ParentIndexNumber",
									"SeasonNumber",
									"SeasonNumber00",
									"SeasonNumber000",
								]),
								nestedNumber(payload, [
									"IndexNumber",
									"EpisodeNumber",
									"EpisodeNumber00",
									"EpisodeNumber000",
								]),
							)
						: undefined;
				if (entitySchemaSlug === "show" && !locator) {
					return failureResult(catalogMessage("integration.webhook.missing-episode", { provider }));
				}
				return progressResult({
					occurredAt,
					consumedOn: [provider],
					progressPercent: percent,
					...(locator ? { unresolvedEpisode: locator } : {}),
					entityRef: resolvedMediaRef(entitySchemaSlug, metadataProvider, id, label),
				});
			}),
		),
		Effect.orElseSucceed(() =>
			failureResult(catalogMessage("integration.webhook.invalid-payload", { provider })),
		),
	);
