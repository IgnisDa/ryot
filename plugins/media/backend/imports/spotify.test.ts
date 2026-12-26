import { describe, expect, it } from "bun:test";

import { catalogMessage } from "../../shared/messages.generated";
import { adaptSpotifyStreamingHistory } from "./spotify";

const play = (
	ts: string,
	trackId: string,
	overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
	ts,
	ms_played: 215400,
	reason_end: "trackdone",
	spotify_track_uri: `spotify:track:${trackId}`,
	master_metadata_track_name: `Track ${trackId}`,
	...overrides,
});

const file = (rows: unknown, name = "Streaming_History_Audio_2020.json") => ({ name, rows });

describe("adaptSpotifyStreamingHistory", () => {
	it("preserves exact fractional minutes, recorded zero, and missing duration", () => {
		const result = adaptSpotifyStreamingHistory([
			file([1, 0, null].map((ms_played) => play("2020-01-01T00:00:00Z", "a", { ms_played }))),
		]);
		expect(result.entityGroups[0]?.events.map((event) => event.properties)).toEqual([
			{ timeSpent: 1 / 60000, consumedOn: ["Spotify"] },
			{ timeSpent: 0, consumedOn: ["Spotify"] },
			{ consumedOn: ["Spotify"] },
		]);
	});
	it("records only finished track plays and skips episodes and audiobooks without failures", () => {
		const result = adaptSpotifyStreamingHistory([
			file([
				play("2020-01-01T00:00:00Z", "a"),
				play("2020-01-01T00:05:00Z", "a", { reason_end: "fwdbtn" }),
				play("2020-01-01T00:06:00Z", "a", { reason_end: "endplay" }),
				play("2020-01-01T00:07:00Z", "a", { reason_end: null }),
				play("2020-01-01T00:08:00Z", "a", { incognito_mode: true }),
				play("2020-01-01T00:09:00Z", "ignored", { spotify_track_uri: null }),
				play("2020-01-01T00:10:00Z", "ignored", { spotify_track_uri: "spotify:episode:e1" }),
				play("2020-01-01T00:11:00Z", "ignored", { spotify_track_uri: "spotify:audiobook:b1" }),
			]),
		]);

		expect(result.failures).toEqual([]);
		expect(result.totalItems).toBe(1);
		expect(result.entityGroups[0]?.events.map(({ occurredAt }) => occurredAt)).toEqual([
			"2020-01-01T00:00:00.000Z",
			"2020-01-01T00:08:00.000Z",
		]);
	});

	it("reports a finished play with an invalid end time as a failure after the item indices", () => {
		const result = adaptSpotifyStreamingHistory([
			file([
				play("not a date", "bad"),
				play("2020-01-01T00:00:00Z", "a"),
				play("2020-01-01T00:01:00Z", "bad"),
			]),
		]);

		expect(result.totalItems).toBe(3);
		expect(result.entityGroups.map(({ itemIndex }) => itemIndex)).toEqual([0, 1]);
		expect(result.failures).toEqual([
			{
				itemIndex: 2,
				sourceLabel: "Track bad",
				entitySchemaSlug: "music",
				stage: "input_transformation",
				sourceIdentifier: "spotify:track:bad",
				detail: catalogMessage("import-failure.invalid-value", { field: "ts" }),
			},
		]);
	});
});
