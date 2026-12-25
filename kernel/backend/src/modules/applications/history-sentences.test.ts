import { expect, test } from "bun:test";

import { historySentence, partOfKey } from "./history-sentences";

const position = { event: "position.position" } as const;
const sentences = [
	{ text: { key: "read.page" }, params: { page: position, unit: { entity: "unit" } } },
	{
		text: { key: "read.time" },
		params: {
			verb: { text: "read" },
			hours: { ...position, amount: "hours-of-minutes" },
			minutes: { ...position, amount: "minutes-of-minutes" },
		},
	},
	{
		text: { key: "read.percent" },
		params: { percent: { amount: "percent", event: "progressPercent" } },
	},
	{ text: { key: "read.series" }, params: { series: { partOf: ["volume", "series"] } } },
] as const;
const nothing = { event: {}, entity: {}, partOf: new Map<string, string>() };

test.each([
	[
		"uses the first sentence the record fills",
		{ entity: { unit: "page" }, event: { progressPercent: 40, position: { position: 120 } } },
		{ key: "read.page", params: { page: 120, unit: "page" } },
	],
	[
		"carries rounded minutes into the hours",
		{ entity: {}, event: { position: { position: 119.6 } } },
		{ key: "read.time", params: { hours: 2, minutes: 0, verb: "read" } },
	],
	[
		"skips a length of time under half a minute",
		{ entity: {}, event: { progressPercent: 40, position: { position: 0.2 } } },
		{ key: "read.percent", params: { percent: 0.4 } },
	],
	[
		"names what the item is part of",
		{ partOf: new Map([[partOfKey(["volume", "series"]), "Dune"]]) },
		{ key: "read.series", params: { series: "Dune" } },
	],
])("%s", (_, facts, expected) => {
	expect(historySentence("plugin", sentences, { ...nothing, ...facts })).toEqual({
		namespace: "plugin",
		...expected,
	});
});

test("leaves a record none of them describe to its event's name", () => {
	expect(historySentence("plugin", sentences, nothing)).toBeUndefined();
});
