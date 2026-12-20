import { describe, expect, it } from "bun:test";

import { screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { AppIcon } from "./icon";

describe("app icon", () => {
	it("hides a registered icon from assistive technology", () => {
		const { container } = render(<AppIcon name="film" />);
		const icon = container.querySelector("svg");

		expect(icon?.getAttribute("data-app-icon")).toBe("film");
		expect(icon?.getAttribute("aria-hidden")).toBe("true");
		expect(screen.queryByRole("img")).toBeNull();
	});

	it("renders the fallback for an unknown icon", () => {
		const { container } = render(<AppIcon name="fixture" />);
		const icon = container.querySelector("svg");

		expect(icon?.getAttribute("data-app-icon")).toBe("fallback");
	});
});
