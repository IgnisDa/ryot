import { expect, test } from "bun:test";

import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";

import { validAnswers, validDesign } from "./tracker-values";

const field = { options: [], maximum: null, retired: false };
const options = [
	{ id: "a", name: "A", retired: false },
	{ id: "b", name: "B", retired: true },
];
const definition: TrackerDefinition = {
	revision: 1,
	id: "journal",
	retired: false,
	name: "Journal",
	hintFieldId: null,
	itemName: "Subject",
	itemTypeId: "subjects",
	entryName: "Observation",
	fields: [
		{ ...field, id: "count", name: "Count", kind: "number" },
		{ ...field, id: "day", name: "Day", kind: "date" },
		{ ...field, maximum: 5, id: "value", name: "Value", kind: "rating" },
		{ ...field, options, id: "tags", name: "Tags", kind: "multiple" },
		{ ...field, options, id: "tag", name: "Tag", kind: "choice" },
		{ ...field, id: "note", name: "Note", kind: "text", retired: true },
	],
};
test("validates each answer without reactivating retired values", () => {
	const old = { tag: "b", tags: ["b"], note: "First" };
	expect(
		validAnswers(definition, { count: 0, value: 5, tag: "a", tags: ["a"], day: "2024-02-29" }),
	).toBe(true);
	expect(validAnswers(definition, old)).toBe(false);
	expect(validAnswers(definition, old, undefined, true)).toBe(true);
	expect(validAnswers(definition, { ...old, tags: ["a", "b"] }, old)).toBe(true);
	expect(validAnswers(definition, { ...old, note: "Different" }, old)).toBe(false);
	expect(validAnswers(definition, { tags: ["a", "a"] })).toBe(false);
	expect(validAnswers(definition, { day: "2025-02-29" })).toBe(false);
	expect(validAnswers(definition, { value: 6 })).toBe(false);
	expect(validAnswers(definition, { value: 2.5 })).toBe(false);
	expect(validAnswers(definition, { count: "0" })).toBe(false);
});
test("keeps field meaning and retired options across revisions", () => {
	const edit = { retired: false, expectedRevision: 1 };
	expect(validDesign({ ...edit, design: { ...definition, name: "Revised" } }, [definition])).toBe(
		true,
	);
	expect(
		validDesign(
			{
				...edit,
				design: {
					...definition,
					fields: definition.fields.map((f) =>
						f.id === "tag" ? { ...f, options: options.slice(0, 1) } : f,
					),
				},
			},
			[definition],
		),
	).toBe(false);
	expect(
		validDesign(
			{
				...edit,
				design: {
					...definition,
					fields: definition.fields.map((f) => (f.id === "count" ? { ...f, kind: "text" } : f)),
				},
			},
			[definition],
		),
	).toBe(false);
});

test("preserves ordered opinions and rejects incompatible answers or map settings", () => {
	const design: TrackerDefinition = {
		...definition,
		map: true,
		fields: [
			{ ...field, id: "where", name: "Where", kind: "location" },
			{ ...field, id: "scores", name: "Scores", kind: "ratings" },
			{ ...field, id: "photos", name: "Images", kind: "photos" },
			{ ...field, id: "links", name: "Links", kind: "links" },
		],
	};
	const row = { id: "one", rating: 4, again: false, name: "Sample", favorite: true };
	const edit = { design, retired: false, expectedRevision: 0 };
	expect(validDesign(edit, [])).toBe(true);
	expect(validDesign({ ...edit, design: { ...design, revisitFieldId: "where" } }, [])).toBe(false);
	expect(validDesign({ ...edit, design: { ...design, fields: [] } }, [])).toBe(false);
	expect(
		validAnswers(design, { scores: { kind: "ratings", rows: [row, { ...row, id: "two" }] } }),
	).toBe(true);
	expect(validAnswers(design, { scores: { kind: "ratings", rows: [row, row] } })).toBe(false);
	expect(validAnswers(design, { where: "nowhere" })).toBe(false);
	expect(validAnswers(design, { photos: { kind: "photos", ids: ["a", "a"] } })).toBe(false);
	const link = { key: "t:one", title: "One" };
	expect(validAnswers(design, { links: { kind: "links", entries: [link, link] } })).toBe(false);
});
