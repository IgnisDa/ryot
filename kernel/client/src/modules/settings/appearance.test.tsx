import { describe, expect, it } from "bun:test";

import { fireEvent, render, screen } from "@testing-library/react";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { Appearance } from "#/modules/settings/appearance";
import { makeTestThemeStore } from "#/modules/theme/store.test-store";

describe("Appearance", () => {
	it("renders a labelled radiogroup with the current preference checked", () => {
		render(<Appearance theme={makeTestThemeStore("dark")} />, { wrapper: testI18nWrapper() });

		expect(screen.getByRole("radiogroup", { name: "Appearance" })).toBeTruthy();
		const light = screen.getByRole("radio", { name: "Use light theme" });
		const dark = screen.getByRole("radio", { name: "Use dark theme" });
		const system = screen.getByRole("radio", { name: "Use system theme" });

		expect(light.getAttribute("aria-checked")).toBe("false");
		expect(dark.getAttribute("aria-checked")).toBe("true");
		expect(system.getAttribute("aria-checked")).toBe("false");
	});

	it("selects a preference through the store and updates the checked state", () => {
		const theme = makeTestThemeStore("system");
		render(<Appearance theme={theme} />, { wrapper: testI18nWrapper() });

		fireEvent.click(screen.getByRole("radio", { name: "Use light theme" }));

		expect(theme.getPreference()).toBe("light");
		expect(
			screen.getByRole("radio", { name: "Use light theme" }).getAttribute("aria-checked"),
		).toBe("true");
		expect(
			screen.getByRole("radio", { name: "Use system theme" }).getAttribute("aria-checked"),
		).toBe("false");
	});
});
