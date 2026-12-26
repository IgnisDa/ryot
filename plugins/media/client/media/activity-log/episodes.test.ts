import { describe, expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";

import { unplayed } from "../../../tests/client/activity-log/draft-fixture";
import { defaultSeasonNumber, selectedEpisode } from "./episodes";

describe("episodes and copy", () => {
	it("defaults the season to the next-up season, else the first regular one", () => {
		const seasons = [
			{ id: "s0", seasonNumber: 0, name: "Specials" },
			{ id: "s1", seasonNumber: 1, name: "Season 1" },
			{ id: "s2", seasonNumber: 2, name: "Season 2" },
		];
		const nextUp = { id: "e", name: "E", seasonNumber: 2, episodeNumber: 5 };
		expect(defaultSeasonNumber({ nextUp, seasons })).toBe(2);
		expect(
			defaultSeasonNumber({ seasons: seasons.slice(1, 2), nextUp: { seasonNumber: 125 } }),
		).toBe(125);
		expect(defaultSeasonNumber({ seasons, nextUp: null })).toBe(1);
		expect(defaultSeasonNumber({ nextUp: null, seasons: seasons.slice(0, 1) })).toBe(0);
		expect(defaultSeasonNumber({ seasons: [], nextUp: null })).toBeUndefined();
	});

	it("selects the explicit choice, then next-up for its season, then the first listed", () => {
		const choices = [
			{
				...unplayed,
				id: "a",
				name: "A",
				seasonNumber: 1,
				episodeNumber: 1,
				state: "complete" as const,
			},
			{
				...unplayed,
				id: "b",
				name: "B",
				seasonNumber: 1,
				episodeNumber: 2,
				state: "untracked" as const,
			},
		];
		const nextUp = { ...unplayed, id: "b", name: "B", seasonNumber: 1, episodeNumber: 2 };
		const pick = (selectedId: string | undefined, season: null | number, up = nextUp) =>
			selectedEpisode({ choices, nextUp: up, selectedId, initial: undefined, seasonNumber: season })
				?.id;
		expect(pick("a", 1)).toBe("a");
		expect(pick(undefined, 1)).toBe("b");
		expect(pick(undefined, 2)).toBe("a");
		expect(
			selectedEpisode({
				nextUp,
				choices: [],
				seasonNumber: 1,
				initial: undefined,
				selectedId: undefined,
			}),
		).toMatchObject({ id: "b", seasonNumber: 1, state: "untracked" });
	});

	it("keeps an initial episode selected when it is not among the listed choices", () => {
		const initial = {
			...unplayed,
			id: "z",
			name: "Z",
			seasonNumber: 2,
			episodeNumber: 9,
			state: "complete" as const,
		};
		const nextUp = { ...unplayed, id: "b", name: "B", seasonNumber: 1, episodeNumber: 2 };
		expect(
			selectedEpisode({ nextUp, initial, choices: [], seasonNumber: 2, selectedId: "z" }),
		).toEqual(initial);
		expect(
			selectedEpisode({ nextUp, initial, choices: [], seasonNumber: 2, selectedId: undefined }),
		).toBeUndefined();
	});
});
