import { describe, expect, it } from "bun:test";

import { Duration } from "effect";

import { parseFrequentSchedule } from "./service";

const frequentIntervalMillis = (value: string | undefined) => {
	const parsed = parseFrequentSchedule(value);
	return parsed === null ? null : Duration.toMillis(parsed);
};

describe("parseFrequentSchedule", () => {
	it("parses 'every 2 hours' as a two-hour interval", () => {
		expect(frequentIntervalMillis("every 2 hours")).toBe(7_200_000);
	});

	it("returns null for a non-positive amount", () => {
		expect(frequentIntervalMillis("every 0 minutes")).toBeNull();
	});
});
