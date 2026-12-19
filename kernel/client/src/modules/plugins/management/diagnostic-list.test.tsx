import { expect } from "bun:test";

import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import { render, screen } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { PluginDiagnosticList } from "#/modules/plugins/management/diagnostic-list";

const wrapper = testI18nWrapper([]);

const diagnostic = (overrides: Partial<PluginDiagnostic>): PluginDiagnostic => ({
	phase: "compile",
	severity: "error",
	code: "compile-failed",
	message: "Cannot find name 'query'.",
	...overrides,
});

it("names each problem's position in its file as far as the build knows it", () => {
	render(
		<PluginDiagnosticList
			diagnostics={[
				diagnostic({ line: 3, column: 7, file: "backend/search.ts" }),
				diagnostic({ line: 12, message: "Unused key", file: "shared/messages/en.json" }),
				diagnostic({ file: "manifest/plugin.ts", message: "Invalid plugin manifest" }),
				diagnostic({ message: "The source has no manifest/plugin.ts" }),
			]}
		/>,
		{ wrapper },
	);
	expect(screen.getByText("backend/search.ts:3:7")).toBeDefined();
	expect(screen.getByText("shared/messages/en.json:12")).toBeDefined();
	expect(screen.getByText("manifest/plugin.ts")).toBeDefined();
	expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
		"backend/search.ts:3:7Cannot find name 'query'.",
		"shared/messages/en.json:12Unused key",
		"manifest/plugin.tsInvalid plugin manifest",
		"The source has no manifest/plugin.ts",
	]);
});

it("lists the first ten problems and counts the rest", () => {
	render(
		<PluginDiagnosticList
			diagnostics={Array.from({ length: 12 }, (_, index) =>
				diagnostic({ message: `Problem ${index + 1}` }),
			)}
		/>,
		{ wrapper },
	);
	const items = screen.getAllByRole("listitem").map((item) => item.textContent);
	expect(items).toHaveLength(11);
	expect(items.at(9)).toBe("Problem 10");
	expect(items.at(10)).toBe("2 more problems");
});

it("renders nothing without diagnostics", () => {
	const view = render(<PluginDiagnosticList diagnostics={[]} />, { wrapper });
	expect(view.container.childElementCount).toBe(0);
});
