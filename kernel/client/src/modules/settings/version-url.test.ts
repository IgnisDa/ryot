import { describe, expect, it } from "bun:test";

import { versionUrl } from "#/modules/settings/version-url";

describe("version url", () => {
	it("links a described version to its commit", () => {
		expect(versionUrl("v10.5.1-4111-g351b4292a3-dirty")).toBe(
			"https://github.com/IgnisDa/ryot/commit/351b4292a3",
		);
	});
});
