import { describe, expect, it } from "bun:test";

import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";

import { answerDraft, buildAnswers, offeredOptions } from "./records-answers";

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
const fields = [note, count, again, score, day, old, level];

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
});
