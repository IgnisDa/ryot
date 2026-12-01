import { describe, expect, it } from "bun:test";

import { Option, Schema } from "@ryot-app/plugin-kit/effect";

import { ConsumedOn, consumedOnLabel, mergeConsumedOn } from "./consumed-on";

const decode = (value: unknown) =>
	Option.getOrUndefined(Schema.decodeUnknownOption(ConsumedOn)(value));

describe("ConsumedOn", () => {
	it("trims sources and keeps their order", () => {
		expect(decode([" Netflix ", "Plex"])).toEqual(["Netflix", "Plex"]);
	});

	it("rejects empty lists, blank sources and duplicates ignoring case", () => {
		expect(decode([])).toBeUndefined();
		expect(decode(["  "])).toBeUndefined();
		expect(decode(["Plex", " plex "])).toBeUndefined();
	});

	it("rejects a bare string", () => {
		expect(decode("Plex")).toBeUndefined();
	});
});

describe("mergeConsumedOn", () => {
	it("unions lists in first-seen order, ignoring case", () => {
		expect(mergeConsumedOn(["Plex", "Netflix"], [], ["netflix", "Kindle"])).toEqual([
			"Plex",
			"Netflix",
			"Kindle",
		]);
	});
});

describe("consumedOnLabel", () => {
	it("joins sources and is undefined without any", () => {
		expect(consumedOnLabel(["Plex", "Netflix"])).toBe("Plex, Netflix");
		expect(consumedOnLabel([])).toBeUndefined();
		expect(consumedOnLabel(null)).toBeUndefined();
	});
});
