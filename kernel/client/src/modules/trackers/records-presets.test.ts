import { describe, expect, it } from "bun:test";

import type { FormPreset, FormRule } from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";

import { choosePreset, entryPresets, presetAnswers, resolveQuestions } from "./records-presets";

const field = (overrides: Partial<TrackerField> & Pick<TrackerField, "id" | "kind">) => ({
	options: [],
	maximum: null,
	retired: false,
	name: overrides.id,
	...overrides,
});

const rule = (overrides: Partial<FormRule> & Pick<FormRule, "fieldId">): FormRule => ({
	when: null,
	hidden: false,
	initial: null,
	required: false,
	...overrides,
});

const note = field({ id: "note", kind: "text" });
const again = field({ id: "again", kind: "boolean" });
const score = field({ maximum: 5, id: "score", kind: "rating" });
const old = field({ id: "old", kind: "text", retired: true });
const level = field({
	id: "level",
	kind: "choice",
	options: [
		{ id: "low", name: "Low", retired: false },
		{ id: "high", name: "High", retired: true },
	],
});
const fields = [note, again, score, old, level];

const preset = (id: string, rules: readonly FormRule[]): FormPreset => ({ id, rules, name: id });
const ids = (questions: ReturnType<typeof resolveQuestions>) =>
	questions.map((question) => question.field.id);

describe("form presets", () => {
	it("orders ruled fields first, appends unruled active fields and leaves out hidden ones", () => {
		const questions = resolveQuestions(
			fields,
			preset("default", [
				rule({ fieldId: "level" }),
				rule({ fieldId: "old" }),
				rule({ fieldId: "gone" }),
				rule({ hidden: true, fieldId: "note" }),
				rule({ hidden: true, fieldId: "level" }),
			]),
		);
		expect(ids(questions)).toEqual(["level", "again", "score"]);
		expect(ids(resolveQuestions(fields, null))).toEqual(["note", "again", "score", "level"]);
	});

	it("skips defaults and conditions that no longer fit the fields", () => {
		const questions = resolveQuestions(
			fields,
			preset("default", [
				rule({ initial: 9, fieldId: "score" }),
				rule({ initial: "high", fieldId: "level" }),
				rule({ initial: "x", fieldId: "again" }),
				rule({ fieldId: "note", when: { value: true, fieldId: "score" } }),
			]),
		);
		expect(questions.map(({ when, initial }) => ({ when, initial }))).toEqual([
			{ when: null, initial: undefined },
			{ when: null, initial: undefined },
			{ when: null, initial: undefined },
			{ when: null, initial: undefined },
		]);
		const later = resolveQuestions(
			fields,
			preset("default", [
				rule({ fieldId: "note", when: { value: true, fieldId: "again" } }),
				rule({ fieldId: "again" }),
			]),
		);
		expect(later[0].when).toBeNull();
	});

	it("asks a conditional question only while the earlier answer matches", () => {
		const questions = resolveQuestions(
			fields,
			preset("default", [
				rule({ initial: true, fieldId: "again" }),
				rule({ required: true, fieldId: "level", when: { value: true, fieldId: "again" } }),
				rule({ fieldId: "note", when: { value: "low", fieldId: "level" } }),
				rule({ hidden: true, fieldId: "score" }),
			]),
		);
		const asked = presetAnswers(questions, {}, {});
		expect(ids(asked.shown)).toEqual(["again", "level"]);
		expect(asked.answers).toEqual({ again: true });
		expect(asked.problems).toEqual(new Map([["level", "required"]]));
		const chosen = presetAnswers(questions, {}, { score: "4", level: "low", note: " Kept " });
		expect(ids(chosen.shown)).toEqual(["again", "level", "note"]);
		expect(chosen.answers).toEqual({ again: true, level: "low", note: "Kept" });
		expect(chosen.problems.size).toBe(0);
		const declined = presetAnswers(questions, {}, { again: false, level: "low", note: "Kept" });
		expect(declined.answers).toEqual({ again: false });
		expect(ids(declined.shown)).toEqual(["again"]);
	});

	it("falls back to the default preset, then to every question", () => {
		const presets = [preset("quick", []), preset("default", [])];
		expect(choosePreset(presets, "quick")?.id).toBe("quick");
		expect(choosePreset(presets, "removed")?.id).toBe("default");
		expect(choosePreset(presets, undefined)?.id).toBe("default");
		expect(choosePreset(presets, null)).toBeNull();
		expect(choosePreset([preset("quick", [])], undefined)).toBeNull();
	});

	it("reads the entry presets of one tracker", () => {
		const presets = [preset("default", [])];
		const forms = [
			{ presets: [], key: "t:other", scope: "entry" },
			{ presets: [], scope: "item", key: "t:dining" },
			{ presets, scope: "entry", key: "t:dining" },
		];
		expect(entryPresets(forms, "dining")).toBe(presets);
		expect(entryPresets(undefined, "dining")).toEqual([]);
	});
});
