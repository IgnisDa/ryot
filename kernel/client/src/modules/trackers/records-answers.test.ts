import { describe, expect, it } from "bun:test";

import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { testFormatters, testKernelText } from "@ryot-io/kernel-messages/testing";

import {
	answerDraft,
	answerSummary,
	buildAnswers,
	offeredOptions,
	ratingNamesFromText,
} from "./records-answers";

const field = (overrides: Partial<TrackerField> & Pick<TrackerField, "id" | "kind">) => ({
	options: [],
	maximum: null,
	retired: false,
	name: overrides.id,
	...overrides,
});

const note = field({ id: "note", kind: "text" });
const count = field({ id: "count", kind: "number" });
const again = field({ id: "again", kind: "boolean" });
const score = field({ maximum: 5, id: "score", kind: "rating" });
const day = field({ id: "day", kind: "date" });
const old = field({ id: "old", kind: "text", retired: true });
const level = field({
	id: "level",
	kind: "choice",
	options: [
		{ id: "low", name: "Low", retired: false },
		{ id: "high", name: "High", retired: true },
	],
});
const list = field({ id: "list", kind: "ratings" });
const spot = field({ id: "spot", kind: "location" });
const fields = [note, count, again, score, day, old, level, list, spot];

const row = (id: string, name: string, rating: null | number = null) => ({
	id,
	name,
	rating,
	again: null,
	favorite: false,
});

describe("record answers", () => {
	it("keeps untouched and retired answers exactly while applying edits", () => {
		const original = { count: 0, unknown: 3, note: "kept", again: false, old: "historic" };
		expect(buildAnswers(fields, original, {}).answers).toEqual(original);
		expect(
			buildAnswers(fields, original, { old: "x", count: "", again: undefined, note: "  changed " })
				.answers,
		).toEqual({ unknown: 3, note: "changed", old: "historic" });
	});

	it("records false and zero separately from a missing answer", () => {
		expect(buildAnswers(fields, {}, { score: "", count: "0", again: false }).answers).toEqual({
			count: 0,
			again: false,
		});
		expect(answerDraft(again, undefined)).toBeUndefined();
		expect(answerDraft(again, false)).toBe(false);
		expect(answerDraft(count, 0)).toBe("0");
	});

	it("reports invalid drafts without changing the stored answer", () => {
		const result = buildAnswers(
			fields,
			{ count: 2 },
			{ score: "6", count: "two", day: "2026-02-30" },
		);
		expect([...result.problems]).toEqual([
			["count", "number"],
			["score", "rating"],
			["day", "date"],
		]);
		expect(result.answers).toEqual({ count: 2 });
		expect(buildAnswers(fields, {}, { score: "5", day: "2026-02-28" }).answers).toEqual({
			score: 5,
			day: "2026-02-28",
		});
	});

	it("offers a retired option only while the answer still holds it", () => {
		expect(offeredOptions(level, undefined).map((option) => option.id)).toEqual(["low"]);
		expect(offeredOptions(level, "high").map((option) => option.id)).toEqual(["low", "high"]);
	});

	it("keeps rated rows in order, drops blank rows and asks for names", () => {
		expect(answerDraft(list, undefined)).toEqual({ rows: [], kind: "ratings" });
		expect(answerDraft(spot, "text")).toBeUndefined();
		const rows = [
			row("b", " Second ", 4),
			row("blank", " "),
			{ ...row("a", "First"), again: false, favorite: true },
		];
		expect(buildAnswers(fields, {}, { list: { rows, kind: "ratings" } }).answers).toEqual({
			list: {
				kind: "ratings",
				rows: [row("b", "Second", 4), { ...row("a", "First"), again: false, favorite: true }],
			},
		});
		expect(
			buildAnswers(
				fields,
				{ list: { kind: "ratings", rows: [row("a", "Kept")] } },
				{ list: { kind: "ratings", rows: [row("blank", "")] } },
			).answers,
		).toEqual({});
		const unnamed = buildAnswers(
			fields,
			{},
			{ list: { kind: "ratings", rows: [row("a", "", 3)] } },
		);
		expect([...unnamed.problems]).toEqual([["list", "ratings"]]);
	});

	it("summarizes rated rows and places", () => {
		const location = { latitude: 1.5, longitude: -2, kind: "location" } as const;
		const ratings = {
			kind: "ratings",
			rows: [{ ...row("a", "First", 4), again: true }, row("b", "Second")],
		} as const;
		expect(
			answerSummary(
				testKernelText,
				testFormatters,
				{
					fields,
					id: "t",
					name: "T",
					revision: 0,
					itemName: "I",
					retired: false,
					entryName: "E",
					itemTypeId: "i",
					hintFieldId: null,
				},
				{ list: ratings, spot: location },
			),
		).toEqual([
			{ id: "list", name: "list", value: "First (4 of 5, again) and Second" },
			{ id: "spot", name: "spot", value: "1.5, -2" },
		]);
	});

	it("turns an earlier text answer into row names", () => {
		expect(ratingNamesFromText("1. First\n- Second\n\n  Third  ")).toEqual([
			"First",
			"Second",
			"Third",
		]);
		expect(ratingNamesFromText("First, Second; Third")).toEqual(["First", "Second", "Third"]);
		expect(ratingNamesFromText("  ")).toEqual([]);
	});
});
