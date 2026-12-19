import { expect, test } from "bun:test";

import type { TemplateDesign } from "@ryot-io/contract/modules/applications/templates";
import type {
	TrackerDefinition,
	TrackerField,
} from "@ryot-io/contract/modules/applications/trackers";

import { mergeTemplate } from "./templates";

const a = { id: "a", name: "First", retired: false };
const b = { id: "b", name: "Second", retired: false };
const choice: TrackerField = {
	id: "tag",
	name: "Tag",
	maximum: null,
	kind: "choice",
	retired: false,
	options: [a, b],
};
const note: TrackerField = {
	id: "note",
	options: [],
	name: "Note",
	kind: "text",
	maximum: null,
	retired: false,
};
const base: TemplateDesign = {
	name: "Journal",
	itemName: "Item",
	entryName: "Entry",
	hintFieldId: "note",
	fields: [choice, note],
};
const current: TrackerDefinition = {
	...base,
	revision: 2,
	id: "journal",
	retired: false,
	itemTypeId: "item",
};

test("an update keeps the labels of removed questions and choices for earlier answers", () => {
	const update = { ...base, hintFieldId: null, fields: [{ ...choice, options: [b] }] };
	const review = mergeTemplate(update, base, current);
	expect(review.archived).toEqual(["Note"]);
	expect(review.changed).toEqual(["Tag", "Journal"]);
	expect(review.design.fields).toEqual([
		{ ...choice, options: [b, { ...a, retired: true }] },
		{ ...note, retired: true },
	]);
	const again = mergeTemplate(update, update, { ...current, ...review.design });
	expect(again.changed).toEqual([]);
	expect(again.local).toEqual([]);
	expect(again.design).toEqual(review.design);
});

test("a changed question cannot repurpose a local answer or revive a locally hidden field", () => {
	const review = mergeTemplate(
		{
			...base,
			fields: [
				{ ...choice, options: [b] },
				{ ...note, kind: "number" },
			],
		},
		base,
		{ ...current, fields: [{ ...choice, retired: true }, note] },
	);
	expect(review.conflicts).toEqual(["Tag", "Note"]);
	expect(review.design.fields).toEqual([{ ...choice, retired: true }, note]);
});
