import { expect, it } from "bun:test";

import { isKernelClientModule, isNeutralPluginModule, isTrustedClientModule } from "./dependencies";

it("keeps host-only, neutral, and private imports in their own scopes", () => {
	const trusted = "@ryot-io/plugin-client-sdk/react";
	const neutral = "@ryot-io/plugin-kit/compression";
	const kernel = "@ryot-io/ryotql-recipes/browse";

	expect(isTrustedClientModule(trusted)).toBe(true);
	expect(isNeutralPluginModule(trusted)).toBe(false);
	expect(isNeutralPluginModule(neutral)).toBe(true);
	expect(isTrustedClientModule(neutral)).toBe(false);
	expect(isKernelClientModule(kernel)).toBe(true);
	expect(isTrustedClientModule(kernel)).toBe(false);
	expect(isNeutralPluginModule(kernel)).toBe(false);

	for (const specifier of [
		"clsx/lite",
		"@ryot-io/plugin-client-sdk/bootstrap",
		"@ryot-io/plugin-ui-sdk/markdown/internal",
		"fflate",
	]) {
		expect(isTrustedClientModule(specifier)).toBe(false);
		expect(isNeutralPluginModule(specifier)).toBe(false);
	}
});
