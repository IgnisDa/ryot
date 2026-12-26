import { describe, expect, it } from "bun:test";

import { Option, Schema } from "@ryot-io/plugin-kit/effect";

import { ConsumedOn } from "./consumed-on";

const decode = (value: unknown) =>
	Option.getOrUndefined(Schema.decodeUnknownOption(ConsumedOn)(value));

describe("ConsumedOn", () => {
	it("rejects empty lists, blank sources and duplicates ignoring case", () => {
		expect(decode([])).toBeUndefined();
		expect(decode(["  "])).toBeUndefined();
		expect(decode(["Plex", " plex "])).toBeUndefined();
	});
});
