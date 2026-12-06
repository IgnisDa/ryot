import { DateTime, Option, Schema } from "@ryot-app/plugin-kit/effect";
import type { LocalMessage } from "@ryot-app/plugin-kit/messages";

import { catalogMessage } from "../../shared/messages.generated";
import type { ImportMediaEntityGroupBuilder } from "./groups";
import type { MediaImportAdapterFailure } from "./schemas";

const PLAYS_PER_ITEM = 6;
const TRACK_URI_PREFIX = "spotify:track:";

const StreamingHistoryFile = Schema.Array(
	Schema.Struct({
		ts: Schema.NullishOr(Schema.String),
		ms_played: Schema.NullishOr(Schema.Finite),
		reason_end: Schema.NullishOr(Schema.String),
		spotify_track_uri: Schema.NullishOr(Schema.String),
		master_metadata_track_name: Schema.NullishOr(Schema.String),
	}),
);

const decodeStreamingHistoryFile = Schema.decodeUnknownOption(StreamingHistoryFile);

type TrackPlays = { name: string; plays: Play[] };
type Play = { occurredAt: string; occurredAtMs: number; timeSpent: null | number };

export const isSpotifyStreamingHistory = (rows: unknown) =>
	Option.isSome(decodeStreamingHistoryFile(rows));

export const adaptSpotifyStreamingHistory = (
	files: ReadonlyArray<{ name: string; rows: unknown }>,
) => {
	const tracks = new Map<string, TrackPlays>();
	const invalidPlays: Array<{ uri: string; label: string; detail: LocalMessage }> = [];
	for (const file of files) {
		const rows = decodeStreamingHistoryFile(file.rows);
		if (Option.isNone(rows)) {
			continue;
		}
		for (const row of rows.value) {
			const uri = row.spotify_track_uri;
			if (!uri?.startsWith(TRACK_URI_PREFIX) || row.reason_end !== "trackdone") {
				continue;
			}
			const trackId = uri.slice(TRACK_URI_PREFIX.length);
			const name = row.master_metadata_track_name?.trim() ?? "";
			const playedAt = row.ts ? DateTime.make(row.ts) : Option.none();
			if (Option.isNone(playedAt)) {
				invalidPlays.push({
					uri,
					label: name || uri,
					detail: catalogMessage("import-failure.invalid-value", { field: "ts" }),
				});
				continue;
			}
			if (row.ms_played !== null && row.ms_played !== undefined && row.ms_played < 0) {
				invalidPlays.push({
					uri,
					label: name || uri,
					detail: catalogMessage("import-failure.invalid-value", { field: "ms_played" }),
				});
				continue;
			}
			const occurredAtMs = DateTime.toEpochMillis(playedAt.value);
			const track = tracks.get(trackId) ?? { name, plays: [] };
			track.name ||= name;
			track.plays.push({
				occurredAtMs,
				occurredAt: DateTime.formatIso(playedAt.value),
				timeSpent: row.ms_played == null ? null : row.ms_played / 60_000,
			});
			tracks.set(trackId, track);
		}
	}

	const entityGroups: ImportMediaEntityGroupBuilder[] = [];
	for (const [trackId, track] of tracks) {
		const plays = track.plays.sort((left, right) => left.occurredAtMs - right.occurredAtMs);
		for (let offset = 0; offset < plays.length; offset += PLAYS_PER_ITEM) {
			entityGroups.push({
				collectionMemberships: [],
				itemIndex: entityGroups.length,
				entityRef: {
					kind: "resolved",
					externalId: trackId,
					entitySchemaSlug: "music",
					providerSlug: "music.spotify",
					sourceLabel: track.name || trackId,
				},
				events: plays
					.slice(offset, offset + PLAYS_PER_ITEM)
					.map((play) => ({
						occurredAt: play.occurredAt,
						eventSchemaSlug: "complete",
						properties: {
							consumedOn: ["Spotify"],
							...(play.timeSpent === null ? {} : { timeSpent: play.timeSpent }),
						},
					})),
			});
		}
	}
	const failures: MediaImportAdapterFailure[] = invalidPlays.map((play, index) => ({
		detail: play.detail,
		sourceLabel: play.label,
		entitySchemaSlug: "music",
		sourceIdentifier: play.uri,
		stage: "input_transformation",
		itemIndex: entityGroups.length + index,
	}));
	return { failures, entityGroups, totalItems: entityGroups.length + failures.length };
};
