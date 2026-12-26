import { describe, expect, it } from "bun:test";

import type {
	TrackerDefinition,
	TrackerField,
} from "@ryot-io/contract/modules/applications/trackers";

import { designOf, draftIssues, draftOf, trackerChanges } from "./draft";

const field = (id: string, overrides: Partial<TrackerField> = {}): TrackerField => ({
	id,
	name: id,
	options: [],
	kind: "text",
	maximum: null,
	retired: false,
	...overrides,
});

const definition = (overrides: Partial<TrackerDefinition> = {}): TrackerDefinition => ({
	revision: 3,
	name: "First",
	retired: false,
	id: "tracker-a",
	itemName: "Thing",
	hintFieldId: "notes",
	itemTypeId: "type-a",
	entryName: "Occurrence",
	fields: [
		field("notes"),
		field("pick", {
			kind: "choice",
			options: [
				{ id: "left", name: "Left", retired: false },
				{ id: "right", name: "Right", retired: false },
			],
		}),
		field("score", { maximum: 5, kind: "rating" }),
	],
	...overrides,
});

describe("tracker drafts", () => {
	it("trims names, drops settings the field type ignores and clears a hint on an archived field", () => {
		const design = designOf({
			...draftOf(definition()),
			name: "  First  ",
			fields: [
				field("notes", { retired: true, name: " Notes " }),
				field("count", {
					maximum: 9,
					kind: "number",
					options: [{ id: "stale", name: "Stale", retired: false }],
				}),
			],
		});
		expect(design.name).toBe("First");
		expect(design.hintFieldId).toBeNull();
		expect(design.fields).toEqual([
			field("notes", { name: "Notes", retired: true }),
			field("count", { kind: "number" }),
		]);
	});

	it("reports missing names, duplicate active names, choices and rating bounds", () => {
		const issues = draftIssues({
			...draftOf(definition()),
			itemName: " ",
			fields: [
				field("a", { name: "Same" }),
				field("b", { name: "same " }),
				field("c", { name: "Same", retired: true }),
				field("d", {
					kind: "choice",
					options: [
						{ id: "x", name: "One", retired: false },
						{ id: "y", name: "one", retired: false },
						{ id: "z", name: "", retired: true },
					],
				}),
				field("e", { kind: "multiple", options: [{ id: "w", name: "Gone", retired: true }] }),
				field("f", { maximum: 101, kind: "rating" }),
			],
		});
		expect(Object.fromEntries(issues)).toEqual({
			itemName: "required",
			"field:a": "duplicate",
			"field:b": "duplicate",
			"option:z": "required",
			"option:x": "duplicate",
			"option:y": "duplicate",
			"options:e": "no-options",
			"maximum:f": "rating-range",
		});
	});

	it("keeps a map only beside an active location and a filter only on an active yes-or-no field", () => {
		const base = draftOf(definition({ hintFieldId: null }));
		const place = field("place", { kind: "location" });
		const again = field("again", { kind: "boolean" });
		expect(designOf({ ...base, map: true, revisitFieldId: "notes" })).toEqual(designOf(base));
		expect(
			designOf({ ...base, map: true, fields: [place, again], revisitFieldId: "again" }),
		).toMatchObject({ map: true, revisitFieldId: "again" });
		const retired = designOf({
			...base,
			map: true,
			revisitFieldId: "again",
			fields: [
				{ ...place, retired: true },
				{ ...again, retired: true },
			],
		});
		expect("map" in retired || "revisitFieldId" in retired).toBe(false);
	});
});

describe("tracker changes", () => {
	it("lists every edit a person approves", () => {
		const original = definition();
		const design = {
			...draftOf(original),
			entryName: "Visit",
			hintFieldId: "added",
			fields: [
				field("notes", { name: "Notes", retired: true }),
				field("pick", {
					kind: "choice",
					options: [
						{ id: "left", name: "Port", retired: false },
						{ id: "right", name: "Right", retired: true },
						{ id: "middle", name: "Middle", retired: false },
					],
				}),
				field("score", { maximum: 10, kind: "rating" }),
				field("added", { name: "Added" }),
			],
		};
		expect(trackerChanges(original, { design, retired: true, expectedRevision: 3 })).toEqual([
			{ to: "Visit", from: "Occurrence", kind: "entry-renamed" },
			{ to: "Notes", from: "notes", kind: "field-renamed" },
			{ field: "Notes", kind: "field-archived" },
			{ to: "Port", from: "Left", field: "pick", kind: "option-renamed" },
			{ field: "pick", option: "Right", kind: "option-archived" },
			{ field: "pick", option: "Middle", kind: "option-added" },
			{ maximum: 10, field: "score", kind: "rating-scale" },
			{ field: "Added", kind: "field-added" },
			{ field: "Notes", kind: "hint-removed" },
			{ field: "Added", kind: "hint-shown" },
			{ kind: "archive" },
		]);
	});
});
