import { describe, expect, it } from "bun:test";

import { testMediaCopy } from "../../tests/client/test-text";
import { mediaListStateDetail, mediaProgressLabel } from "./activity-copy";

describe("media activity copy", () => {
	it("keeps the fraction of a percentage", () => {
		expect<string | undefined>(
			mediaProgressLabel(testMediaCopy, {
				position: null,
				positionTotal: null,
				progressPercent: 42.5,
			}),
		).toBe("42.5% through");
	});

	it("shows the AniList observation state, snapshot position, and repeat metadata", () => {
		expect<string | undefined>(
			mediaListStateDetail(testMediaCopy, {
				listState: {
					repeatCount: 2,
					source: "anilist",
					state: "in_progress",
					sourceEntryId: "entry-1",
					sourceAccountId: "account-1",
					sourceUpdatedAt: "2026-05-01T10:00:00.000Z",
					position: { volume: 0, position: 0, unit: "chapters" },
				},
			}),
		).toBe("In progress · Vol 0, Ch 0 · Repeated 2 times");
	});

	it("leaves out the repeat count of a list entry that was never repeated", () => {
		expect<string | undefined>(
			mediaListStateDetail(testMediaCopy, {
				listState: {
					repeatCount: 0,
					source: "anilist",
					state: "in_progress",
					sourceEntryId: "entry-1",
					sourceAccountId: "account-1",
					sourceUpdatedAt: "2026-05-01T10:00:00.000Z",
				},
			}),
		).toBe("In progress");
	});
});
