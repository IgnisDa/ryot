import { expect, test } from "bun:test";

import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";

import { keepFieldChanges } from "./builtin-fields-service";

const field = (id: string, options: TrackerField["options"]): TrackerField => ({
	id,
	options,
	name: id,
	maximum: null,
	retired: false,
	kind: "multiple",
});

test("keeps the person's fields and choices while adding ones saved elsewhere", () => {
	const mine = [
		field("genre", [
			{ id: "drama", name: "Drama", retired: true },
			{ id: "comedy", name: "Comedy", retired: false },
		]),
		field("mood", []),
	];
	const latest = [
		field("genre", [
			{ id: "drama", name: "Drama", retired: false },
			{ id: "horror", name: "Horror", retired: false },
		]),
		field("venue", []),
	];
	expect(keepFieldChanges(mine, latest)).toEqual([
		field("genre", [
			{ id: "drama", name: "Drama", retired: true },
			{ id: "comedy", name: "Comedy", retired: false },
			{ id: "horror", name: "Horror", retired: false },
		]),
		field("mood", []),
		field("venue", []),
	]);
});
