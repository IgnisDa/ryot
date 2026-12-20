import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { screen } from "@testing-library/react";

import { ActionDock } from "./action-dock";
import { render } from "./i18n.test-support";

describe("ActionDock", () => {
	it("labels its region and clears the bottom safe area", () => {
		render(
			<ActionDock safeAreaBottom={34} label={testText("Timers")}>
				<button type="button">Skip break</button>
			</ActionDock>,
		);

		const dock = screen.getByRole("region", { name: "Timers" });
		expect(dock.style.bottom).toBe("42px");
		expect(dock.contains(screen.getByRole("button", { name: "Skip break" }))).toBe(true);
	});
});
