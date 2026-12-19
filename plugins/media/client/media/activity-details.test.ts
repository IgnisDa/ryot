import { describe, expect, it } from "bun:test";

import { testMediaCopy } from "../../tests/client/test-text";
import { mediaActivityDetailsLabel } from "./activity-details";

describe("mediaActivityDetailsLabel", () => {
	it("joins the platform, sources and completion extent a record carries", () => {
		expect<string | undefined>(
			mediaActivityDetailsLabel(testMediaCopy, {
				platform: "PlayStation 5",
				completionExtent: "mainAndExtras",
				consumedOn: ["PlayStation Store", "Physical"],
			}),
		).toBe("PlayStation 5 · PlayStation Store and Physical · Main + extras");
		expect<string | undefined>(
			mediaActivityDetailsLabel(testMediaCopy, { consumedOn: ["Plex"] }),
		).toBe("Plex");
	});

	it("has no label for a record without details", () => {
		expect(mediaActivityDetailsLabel(testMediaCopy, { timeSpent: 30 })).toBeUndefined();
	});
});
