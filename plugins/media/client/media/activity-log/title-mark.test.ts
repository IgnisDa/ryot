import { describe, expect, it } from "bun:test";

import { testMediaCopy } from "../../../tests/client/test-text";
import { mediaActivityLoggers } from "./loggers";
import { type MarkableTitle, titleLead, titleMark, titleProgress, updateMark } from "./title-mark";

const { show, book, anime, manga, movie, "video-game": game } = mediaActivityLoggers;

const title = (overrides: Partial<MarkableTitle> = {}): MarkableTitle => ({
	name: "Heat",
	id: "title-1",
	state: "untracked",
	...overrides,
});

const at = (position: number, unit: "volumes" | "episodes" = "episodes") => ({ unit, position });

const spoken = (mark: ReturnType<typeof titleMark>) =>
	mark === null
		? null
		: {
				entry: mark.entry,
				saved: String(testMediaCopy.local(mark.saved)),
				action: String(testMediaCopy.local(mark.action)),
			};

describe("titleMark", () => {
	it("marks a show's next episode and offers nothing without one", () => {
		const nextUp = { id: "e5", seasonNumber: 2, episodeNumber: 5 };
		expect(spoken(titleMark(show, title({ nextUp })))).toEqual({
			saved: "S2 · E5 watched.",
			action: "Mark S2 · E5 watched",
			entry: {
				kind: "episodes",
				when: { kind: "now" },
				episodeEntityIds: ["e5"],
				parentEntityId: "title-1",
			},
		});
		expect(titleMark(show, title({ nextUp: null, state: "caught_up" }))).toBeNull();
	});

	it("advances a numbered title by one, with or without a known total", () => {
		expect(spoken(titleMark(anime, title({ episodes: 12 })))).toMatchObject({
			action: "Mark episode 1 watched",
			entry: { position: at(1), kind: "progress" },
		});
		expect(titleMark(anime, title({ position: at(12) }))).toMatchObject({
			entry: { position: at(13) },
		});
	});

	it("counts a volume-only manga in volumes, not its chapter total", () => {
		expect(
			spoken(titleMark(manga, title({ volumes: 10, chapters: 3, position: at(3, "volumes") }))),
		).toMatchObject({ saved: "Volume 4 read.", entry: { position: at(4, "volumes") } });
	});

	it("finishes a numbered title at its last entry, and offers nothing once complete", () => {
		for (const position of [27, 28]) {
			expect(titleMark(anime, title({ episodes: 28, position: at(position) }))).toMatchObject({
				entry: { kind: "complete", entityId: "title-1" },
			});
		}
		expect(titleMark(anime, title({ episodes: 28, state: "complete" }))).toBeNull();
		expect(titleMark(movie, title({ state: "complete" }))).toBeNull();
	});
});

describe("titleLead", () => {
	it("starts, updates or finishes long titles and marks short ones", () => {
		expect(titleLead(movie, title()).kind).toBe("mark");
		expect(titleLead(movie, title({ state: "complete" })).kind).toBe("mark");
		expect(titleLead(book, title({ state: "backlog" })).kind).toBe("start");
		expect(titleLead(book, title({ state: "in_progress" })).kind).toBe("update");
		expect(titleLead(book, title({ state: "on_hold", progressPercent: 20 })).kind).toBe("update");
		expect(titleLead(game, title({ state: "in_progress" })).kind).toBe("finish");
		expect(titleLead(book, title({ state: "complete" })).kind).toBe("log");
	});

	it("saves a page update, and finishes the book at its last page", () => {
		const reading = title({ pages: 576, state: "in_progress" });
		const lead = titleLead(book, reading);
		if (lead.kind !== "update") {
			throw new Error("Expected an update");
		}
		expect(updateMark(book, reading, 120, lead.finish).entry).toMatchObject({
			kind: "progress",
			position: { unit: "pages", position: 120 },
		});
		expect(updateMark(book, reading, 576, lead.finish).entry).toMatchObject({ kind: "complete" });
	});
});

describe("titleProgress", () => {
	it("follows watched episodes when episodes are known, else the recorded percent", () => {
		expect(titleProgress(title({ airedEpisodes: 4, watchedEpisodes: 1 }))).toBe(0.25);
		expect(titleProgress(title({ progressPercent: 40 }))).toBe(0.4);
		expect(titleProgress(title({ airedEpisodes: 0, watchedEpisodes: 0 }))).toBe(0);
	});
});
