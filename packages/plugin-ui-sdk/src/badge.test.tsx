import { describe, expect, it } from "bun:test";

import { screen } from "@testing-library/react";

import { Badge } from "./badge";
import { render } from "./i18n.test-support";

describe("Badge", () => {
	it("forwards its attributes so it can be hidden from assistive technology", () => {
		render(
			<Badge aria-hidden="true" data-testid="shortcut">
				/
			</Badge>,
		);

		const badge = screen.getByTestId("shortcut");
		expect(badge.tagName).toBe("SPAN");
		expect(badge.textContent).toBe("/");
		expect(badge.getAttribute("aria-hidden")).toBe("true");
	});
});
