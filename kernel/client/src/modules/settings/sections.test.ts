import { describe, expect, it } from "bun:test";

import { activeSettingsSection } from "#/modules/settings/sections";

describe("activeSettingsSection", () => {
	it("keeps a nested path active under its parent section", () => {
		expect(activeSettingsSection("/settings/account/security")).toBe("account");
	});

	it("returns null for the settings index", () => {
		expect(activeSettingsSection("/settings")).toBeNull();
	});
});
