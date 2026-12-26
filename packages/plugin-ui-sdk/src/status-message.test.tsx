import { describe, expect, it } from "bun:test";

import { screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { StatusMessage } from "./status-message";

describe("StatusMessage", () => {
	it("keeps one live region element across a tone change so content changes are announced", () => {
		const { rerender } = render(<StatusMessage tone="pending">Requesting...</StatusMessage>);
		const region = screen.getByRole("status");

		rerender(<StatusMessage tone="success">Hello, Ryot</StatusMessage>);
		expect(screen.getByRole("status")).toBe(region);
		expect(region.textContent).toBe("Hello, Ryot");

		rerender(<StatusMessage tone="error">Unavailable</StatusMessage>);
		expect(screen.getByRole("alert")).toBe(region);
	});
});
