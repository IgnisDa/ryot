import { expect, it } from "bun:test";

import { isKernelClientModule, isNeutralPluginModule, isTrustedClientModule } from "./dependencies";

it("derives the exact trusted and neutral client import policies from the registry", () => {
	const trusted = [
		"clsx",
		"react",
		"react-dom",
		"react-dom/client",
		"react/jsx-runtime",
		"@ryot-io/plugin-client-sdk",
		"@ryot-io/plugin-client-sdk/browser",
		"@ryot-io/plugin-client-sdk/entity-editor",
		"@ryot-io/plugin-client-sdk/filters",
		"@ryot-io/plugin-client-sdk/plugin",
		"@ryot-io/plugin-client-sdk/react",
		"@ryot-io/plugin-client-sdk/screen",
		"@ryot-io/plugin-ui-sdk",
		"@ryot-io/plugin-ui-sdk/icon",
		"@ryot-io/plugin-ui-sdk/markdown",
		"@ryot-io/plugin-ui-sdk/sync",
		"@ryot-io/plugin-ui-sdk/tint",
		"@ryot-io/plugin-ui-sdk/table",
		"@ryot-io/plugin-ui-sdk/charts",
		"@ryot-io/plugin-ui-sdk/form",
		"@ryot-io/plugin-ui-sdk/schema-form",
		"@ryot-io/plugin-ui-sdk/datetime",
	];
	const neutral = [
		"@ryot-io/plugin-kit/compression",
		"@ryot-io/plugin-kit/effect",
		"@ryot-io/plugin-kit/ryotql",
		"@ryot-io/plugin-kit/schema",
		"@ryot-io/plugin-kit/languages",
		"@ryot-io/plugin-kit/messages",
	];
	const kernel = [
		"@ryot-io/ryotql-recipes/browse",
		"@ryot-io/ryotql-recipes/calendar",
		"@ryot-io/ryotql-recipes/collections",
		"@ryot-io/ryotql-recipes/filters",
		"@ryot-io/ryotql-recipes/publication-browse",
		"@ryot-io/ryotql-recipes/saved-views",
		"@ryot-io/kernel-messages/message",
	];
	for (const specifier of trusted) {
		expect(isTrustedClientModule(specifier)).toBe(true);
		expect(isNeutralPluginModule(specifier)).toBe(false);
	}
	for (const specifier of neutral) {
		expect(isTrustedClientModule(specifier)).toBe(false);
		expect(isNeutralPluginModule(specifier)).toBe(true);
	}
	for (const specifier of kernel) {
		expect(isTrustedClientModule(specifier)).toBe(false);
		expect(isKernelClientModule(specifier)).toBe(true);
	}
	for (const specifier of [
		"clsx/lite",
		"@ryot-io/plugin-client-sdk/bootstrap",
		"@ryot-io/plugin-client-sdk/unknown",
		"@ryot-io/plugin-client-sdk/effect",
		"@ryot-io/plugin-client-sdk/ryotql",
		"@ryot-io/plugin-ui-sdk/unknown",
		"@ryot-io/plugin-ui-sdk/markdown/internal",
		"react-markdown",
		"remark-directive",
		"fflate",
		"@tanstack/react-table",
		"@tanstack/charts",
		"@tanstack/charts/react",
	]) {
		expect(isTrustedClientModule(specifier)).toBe(false);
		expect(isNeutralPluginModule(specifier)).toBe(false);
	}
});
