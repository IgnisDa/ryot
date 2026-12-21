import { describe, expect, it } from "bun:test";

import { screen } from "@testing-library/react";

import { Button } from "./button";
import { render } from "./i18n.test-support";

describe("Button", () => {
	it("blocks activation and reports busy while loading", () => {
		render(<Button loading>Save changes</Button>);

		const button = screen.getByRole("button", { name: "Save changes" });
		expect(button.hasAttribute("disabled")).toBe(true);
		expect(button.getAttribute("aria-busy")).toBe("true");
	});

	it("defaults the link variants to a non-submitting button that an explicit type overrides", () => {
		render(
			<>
				<Button variant="link">Plain</Button>
				<Button variant="linkPlain">Plain tone</Button>
				<Button type="submit" variant="link">
					Submit
				</Button>
				<Button>Primary</Button>
			</>,
		);

		expect(screen.getByRole("button", { name: "Plain" }).getAttribute("type")).toBe("button");
		expect(screen.getByRole("button", { name: "Plain tone" }).getAttribute("type")).toBe("button");
		expect(screen.getByRole("button", { name: "Submit" }).getAttribute("type")).toBe("submit");
		expect(screen.getByRole("button", { name: "Primary" }).hasAttribute("type")).toBe(false);
	});
});
