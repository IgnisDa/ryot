import { describe, expect, it } from "bun:test";

import { testFormatters, testKernelText } from "@ryot-app/kernel-messages/testing";

import { formatRelativeTime } from "./date-time";

const NOW = Date.parse("2026-03-13T09:02:00.000Z");

describe("formatRelativeTime", () => {
	it("describes when something happened in words", () => {
		expect<string>(
			formatRelativeTime(testFormatters, testKernelText, "2026-03-13T09:01:50.000Z", NOW),
		).toBe("just now");
		expect<string>(
			formatRelativeTime(testFormatters, testKernelText, "2026-03-13T09:01:15.000Z", NOW),
		).toBe("1 minute ago");
		expect<string>(
			formatRelativeTime(testFormatters, testKernelText, "2026-03-13T09:00:00.000Z", NOW),
		).toBe("2 minutes ago");
		expect<string>(
			formatRelativeTime(testFormatters, testKernelText, "2026-03-13T08:00:00.000Z", NOW),
		).toBe("1 hour ago");
		expect<string>(
			formatRelativeTime(testFormatters, testKernelText, "2026-03-12T08:00:00.000Z", NOW),
		).toBe("yesterday");
		expect<string>(
			formatRelativeTime(testFormatters, testKernelText, "2026-03-11T08:00:00.000Z", NOW),
		).toBe("2 days ago");
		expect<string>(
			formatRelativeTime(testFormatters, testKernelText, "2026-02-01T08:00:00.000Z", NOW),
		).toBe("Feb 1, 2026");
	});
});
