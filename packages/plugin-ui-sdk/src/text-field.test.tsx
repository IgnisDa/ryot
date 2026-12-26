import { describe, expect, it } from "bun:test";

import { fireEvent, screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { Field, TextField } from "./text-field";

describe("TextField", () => {
	it("reads a decimal comma as a point while someone types", () => {
		const values: string[] = [];
		render(
			<TextField
				defaultValue=""
				inputMode="decimal"
				onChange={(event) => values.push(event.currentTarget.value)}
			/>,
		);

		const input = screen.getByRole("textbox");
		fireEvent.change(input, { target: { value: "22,5" } });
		fireEvent.change(input, { target: { value: "1,234.5" } });
		expect(values).toEqual(["22.5", "1,234.5"]);
	});

	it("shows a typed password on request and hides it again", () => {
		render(<TextField type="password" aria-label="Password" defaultValue="hunter2" />);
		const input = screen.getByLabelText<HTMLInputElement>("Password");
		const toggle = screen.getByRole("button", { name: "Show what you typed" });

		fireEvent.click(toggle);
		expect(input.type).toBe("text");
		expect(input.value).toBe("hunter2");

		fireEvent.click(toggle);
		expect(input.type).toBe("password");
	});
});

describe("Field", () => {
	it("labels its control and describes it with the error before the hint", () => {
		render(
			<Field
				label="Webhook URL"
				error="Use an https:// address."
				hint="Must be reachable from the server."
			>
				{(control) => <TextField {...control} invalid={control.invalid} />}
			</Field>,
		);

		const input = screen.getByRole("textbox", { name: "Webhook URL" });
		expect(input.getAttribute("aria-invalid")).toBe("true");
		const describedBy = (input.getAttribute("aria-describedby") ?? "").split(" ");
		expect(describedBy.map((id) => document.getElementById(id)?.textContent)).toEqual([
			"Use an https:// address.",
			"Must be reachable from the server.",
		]);
		expect(screen.getByRole("alert").textContent).toBe("Use an https:// address.");
	});
});
