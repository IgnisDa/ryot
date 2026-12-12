import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";
import { useState } from "react";

import { render } from "./i18n.test-support";
import { SwitchRow } from "./switch-row";

function Harness(props: { readonly disabled?: boolean }) {
	const [checked, setChecked] = useState(false);
	return (
		<SwitchRow
			checked={checked}
			onChange={setChecked}
			title={testText("Mute sounds")}
			disabled={props.disabled === true}
			description={testText("Silence timers and set alerts.")}
		/>
	);
}

describe("SwitchRow", () => {
	it("names the switch by its title and describes it with its description", () => {
		render(<Harness />);

		const control = screen.getByRole("switch", { name: "Mute sounds" });
		expect(control.getAttribute("aria-describedby")).toBe(
			screen.getByText("Silence timers and set alerts.").id,
		);
	});

	it("toggles when the row's text is clicked", () => {
		render(<Harness />);

		fireEvent.click(screen.getByText("Silence timers and set alerts."));

		expect(screen.getByRole("switch", { name: "Mute sounds" }).getAttribute("aria-checked")).toBe(
			"true",
		);
	});

	it("stays unchanged while disabled", () => {
		render(<Harness disabled />);

		fireEvent.click(screen.getByText("Mute sounds"));

		expect(screen.getByRole("switch", { name: "Mute sounds" }).getAttribute("aria-checked")).toBe(
			"false",
		);
	});
});
