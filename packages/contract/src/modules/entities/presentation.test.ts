import { describe, expect, it } from "bun:test";

import { TimeZone } from "../../schema/time-zone";
import {
	attachPresentations,
	ENTITY_PRESENTATION_FIELD,
	type EntityPresentationPayload,
	rowPresentations,
} from "./presentation";

const payload = (
	schemaSlug: string,
	data: EntityPresentationPayload["data"],
): EntityPresentationPayload => ({
	data,
	schemaSlug,
	scope: "owner",
	pluginId: "sample",
	context: { now: 0, weekStart: 1, settings: null, timeZone: TimeZone.make("UTC") },
});

describe("attached presentations", () => {
	it("read back whole while each repeated value is sent once", () => {
		const payloads = [
			payload("bed", { pages: 10, name: "One" }),
			payload("person", { name: "Two" }),
			null,
			payload("bed", { pages: 30, name: "Three" }),
		];
		const page = attachPresentations(
			[{ title: "One" }, { title: "Two" }, { title: "Untyped" }, { title: "Three" }],
			payloads,
		);
		expect(page.presentations).toHaveLength(2);
		expect(page.items[0]?.[ENTITY_PRESENTATION_FIELD]).toEqual({ source: 0, data: { pages: 10 } });
		expect(rowPresentations(page)).toEqual(payloads);
	});

	it("keep a value whose row field matches only some of the rows", () => {
		const payloads = [payload("bed", { rank: 1 }), payload("bed", { rank: 2 })];
		const page = attachPresentations([{ position: 1 }, { position: 1 }], payloads);
		expect(rowPresentations(page)).toEqual(payloads);
	});
});
