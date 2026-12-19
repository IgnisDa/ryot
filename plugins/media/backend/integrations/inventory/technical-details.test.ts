import { expect, test } from "bun:test";

import { technicalCopyDetails } from "./technical-details";

test.each([
	{ channels: 1, layout: "mono", expected: "1.0" },
	{ channels: 2, expected: "2.0", layout: "stereo" },
	{ channels: 6, expected: "5.1", layout: "5.1(side)" },
	{ channels: 12, layout: "7.1.4", expected: "7.1" },
	{ channels: 8, expected: "7.1", layout: "8 channels" },
	{ channels: 6, expected: "5.1", layout: undefined },
	{ channels: 3, layout: "unknown", expected: undefined },
])("reports $layout with $channels channels as $expected", ({ layout, channels, expected }) => {
	expect(technicalCopyDetails({ audio: [{ layout, channels, codec: "aac" }] }).audioChannels).toBe(
		expected,
	);
});
