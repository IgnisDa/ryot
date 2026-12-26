import { expect, test } from "bun:test";

import { historySentence, partOfKey } from "./history-sentences";

const position = { event: "position.position" } as const;
const sentences = [
	{ text: { key: "grown.leaf" }, params: { leaf: position, unit: { entity: "unit" } } },
	{
		text: { key: "grown.time" },
		params: {
			verb: { text: "grown" },
			hours: { ...position, amount: "hours-of-minutes" },
			minutes: { ...position, amount: "minutes-of-minutes" },
		},
	},
	{
		text: { key: "grown.percent" },
		params: { percent: { amount: "percent", event: "progressPercent" } },
	},
	{ text: { key: "grown.plot" }, params: { plot: { partOf: ["bed", "plot"] } } },
] as const;
const nothing = { event: {}, entity: {}, partOf: new Map<string, string>() };

test.each([
	[
		"uses the first sentence the record fills",
		{ entity: { unit: "leaf" }, event: { progressPercent: 40, position: { position: 120 } } },
		{ key: "grown.leaf", params: { leaf: 120, unit: "leaf" } },
	],
	[
		"carries rounded minutes into the hours",
		{ entity: {}, event: { position: { position: 119.6 } } },
		{ key: "grown.time", params: { hours: 2, minutes: 0, verb: "grown" } },
	],
	[
		"skips a length of time under half a minute",
		{ entity: {}, event: { progressPercent: 40, position: { position: 0.2 } } },
		{ key: "grown.percent", params: { percent: 0.4 } },
	],
	[
		"names what the item is part of",
		{ partOf: new Map([[partOfKey(["bed", "plot"]), "Fern"]]) },
		{ key: "grown.plot", params: { plot: "Fern" } },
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
