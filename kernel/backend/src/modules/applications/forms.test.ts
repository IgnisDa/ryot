import { expect, test } from "bun:test";

import { acceptsPreset, validPresets } from "./forms";

const common = { options: [], maximum: null, retired: false };
const flag = { ...common, id: "seen", kind: "boolean", name: "Observed" } as const;
const count = { ...common, id: "count", name: "Count", kind: "number" } as const;
const fields = [flag, count];
const first = { when: null, hidden: false, initial: false, required: true, fieldId: flag.id };
const next = { ...first, initial: 0, fieldId: count.id, when: { value: true, fieldId: flag.id } };
const form = { id: "observation", name: "Observation", rules: [first, next] };
test("only earlier visible choices can control a question", () => {
	expect(validPresets(fields, [form])).toBe(true);
	expect(validPresets(fields, [{ ...form, rules: [next, first] }])).toBe(false);
	expect(validPresets(fields, [{ ...form, rules: [{ ...first, hidden: true }, next] }])).toBe(
		false,
	);
	expect(validPresets(fields, [{ ...form, rules: [first, { ...next, initial: "invalid" }] }])).toBe(
		false,
	);
});
test("keeps false and zero distinct from skipped answers and drops obsolete conditions", () => {
	expect(acceptsPreset([form], form.id, fields, { seen: false })).toBe(true);
	expect(acceptsPreset([form], form.id, fields, { count: 0, seen: false })).toBe(false);
	expect(acceptsPreset([form], form.id, fields, { seen: true })).toBe(false);
	expect(acceptsPreset([form], form.id, fields, { count: 0, seen: true })).toBe(true);
	expect(acceptsPreset([form], form.id, [{ ...flag, retired: true }, count], { count: 0 })).toBe(
		true,
	);
});
