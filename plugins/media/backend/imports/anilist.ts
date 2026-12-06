import { Effect, Result, Schema, SchemaIssue } from "@ryot-app/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { anilistListState } from "../lib/anilist-list";
import { nowIso, parseZonedDateTime } from "./dates";
import { getOrCreateMediaEntityGroup, type ImportMediaEntityGroupBuilder } from "./groups";
import {
	addCollectionMembership,
	createBacklogEvent,
	createCompleteEvent,
	createDroppedEvent,
	createOnHoldEvent,
	createProgressEvent,
	createReviewEvent,
	finalizeEntityGroups,
	normalizeRating,
} from "./helpers";
import type { MediaImportAdapterFailure } from "./schemas";

const AnilistList = Schema.Struct({
	id: Schema.Int,
	score: Schema.Finite,
	progress: Schema.Int,
	series_id: Schema.Int,
	series_type: Schema.Int,
	progress_volume: Schema.Int,
	status: Schema.optional(Schema.String),
	notes: Schema.optional(Schema.NullOr(Schema.String)),
	updated_at: Schema.optional(Schema.NullOr(Schema.String)),
	custom_lists: Schema.optional(Schema.NullOr(Schema.String)),
});
const AnilistReview = Schema.Struct({
	id: Schema.Int,
	text: Schema.String,
	score: Schema.Finite,
	series_id: Schema.Int,
	summary: Schema.String,
	series_type: Schema.Int,
	updated_at: Schema.String,
});
const AnilistFavorite = Schema.Struct({ favourite_id: Schema.Int, favourite_type: Schema.Int });

const AnilistRoot = Schema.Struct({
	lists: Schema.optional(Schema.Array(Schema.Unknown)),
	reviews: Schema.optional(Schema.Array(Schema.Unknown)),
	favourites: Schema.optional(Schema.Array(Schema.Unknown)),
	user: Schema.optional(
		Schema.Struct({
			custom_lists: Schema.optional(
				Schema.Struct({
					anime: Schema.optional(Schema.Array(Schema.String)),
					manga: Schema.optional(Schema.Array(Schema.String)),
				}),
			),
		}),
	),
});
const decodeRoot = Schema.decodeEffect(Schema.fromJsonString(AnilistRoot));
const decodeCustomListIds = Schema.decodeResult(
	Schema.fromJsonString(Schema.Array(Schema.Unknown)),
);
const decodeList = Schema.decodeUnknownResult(AnilistList);
const decodeReview = Schema.decodeUnknownResult(AnilistReview);
const decodeFavorite = Schema.decodeUnknownResult(AnilistFavorite);
const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();
const issuePaths = (error: Schema.SchemaError) =>
	formatIssue(error.issue).issues.map((issue) =>
		(issue.path ?? [])
			.map((segment) => String(typeof segment === "object" ? segment.key : segment))
			.join("."),
	);
const getSeriesTarget = (seriesType: number) => {
	if (seriesType === 0) {
		return {
			sourceLabelPrefix: "Anime",
			positionUnit: "episodes" as const,
			entitySchemaSlug: "anime" as const,
			providerSlug: "anime.anilist" as const,
		};
	}
	if (seriesType === 1) {
		return {
			sourceLabelPrefix: "Manga",
			positionUnit: "chapters" as const,
			entitySchemaSlug: "manga" as const,
			providerSlug: "manga.anilist" as const,
		};
	}
	return undefined;
};
const getFavoriteTarget = (favoriteType: number) => getSeriesTarget(favoriteType - 1);
const parseAnilistDate = (value: null | string | undefined, timezone: string) =>
	value ? parseZonedDateTime(value, ["YYYY-MM-DD HH:mm:ss"], timezone) : null;
const getLifecycle = (status: string | undefined) => {
	const state = anilistListState(status?.trim().toUpperCase() ?? "");
	return state === "in_progress" ? "progress" : state;
};
const parseCustomListIds = (value: null | string | undefined) => {
	const raw = value?.trim();
	if (!raw) {
		return [];
	}
	const parsed = decodeCustomListIds(raw);
	return Result.isSuccess(parsed)
		? parsed.success.filter(
				(entry): entry is number => typeof entry === "number" && Number.isInteger(entry),
			)
		: [];
};

export const adaptAnilistExport = (jsonText: string, timezone: string, importedAt = nowIso()) =>
	decodeRoot(jsonText).pipe(
		Effect.orDie,
		Effect.map((data) => {
			const failures: MediaImportAdapterFailure[] = [];
			const groupMap = new Map<string, ImportMediaEntityGroupBuilder>();
			const animeCustomLists = data.user?.custom_lists?.anime ?? [];
			const mangaCustomLists = data.user?.custom_lists?.manga ?? [];
			let itemIndex = 0;
			for (const rawItem of data.lists ?? []) {
				const parsed = decodeList(rawItem);
				if (Result.isFailure(parsed)) {
					failures.push({
						itemIndex,
						context: { issues: issuePaths(parsed.failure) },
						detail: catalogMessage("import-failure.malformed-item"),
					});
					itemIndex += 1;
					continue;
				}
				const item = parsed.success;
				if (!Number.isSafeInteger(item.progress) || item.progress < 0) {
					failures.push({
						itemIndex,
						detail: catalogMessage("import-failure.invalid-value", { field: "progress" }),
					});
					itemIndex++;
					continue;
				}
				const target = getSeriesTarget(item.series_type);
				if (!target) {
					failures.push({
						itemIndex,
						sourceIdentifier: String(item.series_id),
						detail: catalogMessage("import-failure.unsupported-type", {
							type: String(item.series_type),
						}),
					});
					itemIndex += 1;
					continue;
				}
				const occurredAt = parseAnilistDate(item.updated_at, timezone) ?? importedAt;
				const volumeProgress = target.entitySchemaSlug === "manga" ? item.progress_volume : 0;
				if (!Number.isSafeInteger(volumeProgress) || volumeProgress < 0) {
					failures.push({
						itemIndex,
						detail: catalogMessage("import-failure.invalid-value", { field: "progress" }),
					});
					itemIndex++;
					continue;
				}
				const sourceLabel = `${target.sourceLabelPrefix} ${item.series_id}`;
				const group = getOrCreateMediaEntityGroup(
					groupMap,
					{
						sourceLabel,
						kind: "resolved",
						providerSlug: target.providerSlug,
						externalId: String(item.series_id),
						entitySchemaSlug: target.entitySchemaSlug,
					},
					itemIndex,
				);
				if (item.progress > 0 || volumeProgress > 0) {
					group.events.push({
						occurredAt,
						eventSchemaSlug: "progress",
						properties: {
							dateUnknown: true,
							position:
								item.progress > 0
									? {
											position: item.progress,
											unit: target.positionUnit,
											...(volumeProgress > 0 ? { volume: volumeProgress } : {}),
										}
									: { unit: "volumes", position: volumeProgress },
						},
					});
				}
				const lifecycle = getLifecycle(item.status);
				if (lifecycle === "progress") {
					group.events.push(createProgressEvent(occurredAt));
				} else if (lifecycle === "backlog") {
					group.events.push(createBacklogEvent(occurredAt));
				} else if (lifecycle === "complete") {
					group.events.push(
						createCompleteEvent({ occurredAt, dateUnknown: true, sourceRun: "baseline" }),
					);
				} else if (lifecycle === "dropped") {
					group.events.push(createDroppedEvent({ occurredAt }));
				} else if (lifecycle === "on_hold") {
					group.events.push(createOnHoldEvent({ occurredAt }));
				}
				const defaultReview = createReviewEvent({
					occurredAt,
					text: item.notes ?? "",
					rating: normalizeRating(String(item.score), 100),
				});
				if (defaultReview) {
					group.events.push(defaultReview);
				}
				const customListNames =
					target.entitySchemaSlug === "anime" ? animeCustomLists : mangaCustomLists;
				for (const listId of parseCustomListIds(item.custom_lists)) {
					const listName = customListNames[listId];
					if (listName) {
						addCollectionMembership(group, listName);
					}
				}
				itemIndex += 1;
			}
			for (const rawReview of data.reviews ?? []) {
				const parsed = decodeReview(rawReview);
				if (Result.isFailure(parsed)) {
					failures.push({
						itemIndex,
						context: { issues: issuePaths(parsed.failure) },
						detail: catalogMessage("import-failure.malformed-item"),
					});
					itemIndex += 1;
					continue;
				}
				const review = parsed.success;
				const target = getSeriesTarget(review.series_type);
				if (!target) {
					failures.push({
						itemIndex,
						sourceIdentifier: String(review.series_id),
						detail: catalogMessage("import-failure.unsupported-type", {
							type: String(review.series_type),
						}),
					});
					itemIndex += 1;
					continue;
				}
				const sourceLabel = `${target.sourceLabelPrefix} ${review.series_id}`;
				const group = getOrCreateMediaEntityGroup(
					groupMap,
					{
						sourceLabel,
						kind: "resolved",
						providerSlug: target.providerSlug,
						externalId: String(review.series_id),
						entitySchemaSlug: target.entitySchemaSlug,
					},
					itemIndex,
				);
				const event = createReviewEvent({
					text: `${review.summary}\n\n${review.text}`,
					rating: normalizeRating(String(review.score), 100),
					occurredAt: parseAnilistDate(review.updated_at, timezone) ?? importedAt,
				});
				if (event) {
					group.events.push(event);
				}
				itemIndex += 1;
			}
			for (const rawFavorite of data.favourites ?? []) {
				const parsed = decodeFavorite(rawFavorite);
				if (Result.isFailure(parsed)) {
					failures.push({
						itemIndex,
						context: { issues: issuePaths(parsed.failure) },
						detail: catalogMessage("import-failure.malformed-item"),
					});
					itemIndex += 1;
					continue;
				}
				const favorite = parsed.success;
				const target = getFavoriteTarget(favorite.favourite_type);
				if (!target) {
					failures.push({
						itemIndex,
						sourceIdentifier: String(favorite.favourite_id),
						detail: catalogMessage("import-failure.unsupported-type", {
							type: String(favorite.favourite_type),
						}),
					});
					itemIndex += 1;
					continue;
				}
				const sourceLabel = `${target.sourceLabelPrefix} ${favorite.favourite_id}`;
				const group = getOrCreateMediaEntityGroup(
					groupMap,
					{
						sourceLabel,
						kind: "resolved",
						providerSlug: target.providerSlug,
						entitySchemaSlug: target.entitySchemaSlug,
						externalId: String(favorite.favourite_id),
					},
					itemIndex,
				);
				addCollectionMembership(group, "Favorite");
				itemIndex += 1;
			}
			return {
				failures,
				totalItems: itemIndex,
				entityGroups: finalizeEntityGroups(groupMap.values()),
			};
		}),
	);
