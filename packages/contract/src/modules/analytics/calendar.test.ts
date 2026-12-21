import { describe, expect, it } from "bun:test";

import { TimeZone, UTC } from "../../schema/time-zone";
import { localDateOf } from "./calendar";

const auckland = TimeZone.make("Pacific/Auckland");

describe("calendar", () => {
	it("reads instants in the zone and leaves date-only values unshifted", () => {
		const lateSunday = "2026-10-11T22:30:00.000Z";
		expect(localDateOf(lateSunday, UTC)).toBe("2026-10-11");
		expect(localDateOf(lateSunday, auckland)).toBe("2026-10-12");
		expect(localDateOf("2026-10-11", auckland)).toBe("2026-10-11");
	});
});
