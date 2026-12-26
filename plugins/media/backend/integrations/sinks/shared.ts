import {
	type ExecutionMetadata,
	executionStartedAt,
	type ScriptHost,
} from "@ryot-io/plugin-backend-sdk/core";
import { readWebhookDelivery } from "@ryot-io/plugin-backend-sdk/imports";
import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { captureSinkRecords } from "../artifacts";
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
	type SinkInput,
	textValue,
	truthy,
} from "../shared";

/** Looks a show up once a day, remembering that there is none only when `rememberMiss` is set. */
export const cachedShow = Effect.fnUntraced(function* <Failure>(
	host: Pick<ScriptHost, "getCachedValue" | "setCachedValue">,
	cacheKey: string,
	rememberMiss: boolean,
	lookup: Effect.Effect<null | string | undefined, Failure>,
) {
	const cached = asRecord(
		yield* host.getCachedValue(cacheKey).pipe(Effect.orElseSucceed(() => null)),
	);
	const cachedId = textValue(cached?.["showId"]);
	if (cachedId || (cached && rememberMiss)) {
		return cachedId;
	}
	const showId = yield* lookup;
	if (rememberMiss || showId) {
		yield* host
			.setCachedValue(cacheKey, { showId: showId ?? null }, 24 * 60 * 60)
			.pipe(Effect.ignore);
	}
	return showId ?? undefined;
});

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

type MediaServer = {
	readonly database: "tmdb" | "tvdb";
	readonly provider: "Emby" | "Jellyfin";
	readonly findShow: (
		payload: unknown,
	) => Effect.Effect<string | undefined, { readonly message: string }>;
};

export const parseMediaServer = (
	{ database, findShow, provider }: MediaServer,
	rawBody: string,
	integrationSpecifics: unknown,
	occurredAt: string,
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
				const id =
					entitySchemaSlug === "show"
						? yield* findShow(payload).pipe(
								Effect.orElseSucceed(() =>
									failureResult(
										catalogMessage("integration.webhook.lookup-failed", {
											provider,
											database: database.toUpperCase(),
										}),
										"provider_resolution",
									),
								),
							)
						: nestedString(payload, [`Provider_${database}`, database]);
				if (typeof id === "object") {
					return id;
				}
				if (!id) {
					return failureResult(
						provider === "Emby" && entitySchemaSlug === "show"
							? catalogMessage("integration.webhook.lookup-failed", { provider, database: "TMDB" })
							: catalogMessage("integration.webhook.missing-identifier", {
									provider,
									database: database.toUpperCase(),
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
					label,
					database,
					occurredAt,
					externalId: id,
					episode: locator,
					consumedOn: provider,
					lot: entitySchemaSlug,
					progressPercent: percent,
				});
			}),
		),
		Effect.orElseSucceed(() =>
			failureResult(catalogMessage("integration.webhook.invalid-payload", { provider })),
		),
	);

export const captureMediaServer = (
	source: string,
	server: MediaServer,
	input: typeof SinkInput.Type,
	host: Pick<ScriptHost, "getCurrentIntegration">,
	execution: ExecutionMetadata,
) =>
	captureSinkRecords(
		source,
		input,
		Effect.gen(function* () {
			const delivery = yield* readWebhookDelivery;
			const occurredAt = yield* executionStartedAt(execution);
			const integration = yield* host.getCurrentIntegration();
			return yield* parseMediaServer(
				server,
				delivery.rawBody,
				integration.providerSpecifics,
				occurredAt,
			);
		}),
	);
