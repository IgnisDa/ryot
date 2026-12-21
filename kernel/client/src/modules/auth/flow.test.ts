import { describe, expect, it } from "bun:test";

import { availableTwoFactorMethods, isTwoFactorRedirect } from "#/modules/auth/flow";

describe("authentication flow", () => {
	it("detects two-factor redirects and chooses configured methods", () => {
		expect(isTwoFactorRedirect({ twoFactorRedirect: true, twoFactorMethods: ["totp"] })).toBe(true);
		expect(isTwoFactorRedirect({ twoFactorRedirect: false })).toBe(false);
		expect(availableTwoFactorMethods(["totp"])).toEqual(["totp", "backupCode"]);
		expect(availableTwoFactorMethods([])).toEqual(["backupCode"]);
	});
});
