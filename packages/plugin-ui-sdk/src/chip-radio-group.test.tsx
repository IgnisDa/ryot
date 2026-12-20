import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";
import { useState } from "react";

import { ChipRadioGroup } from "./chip-radio-group";
import { render } from "./i18n.test-support";

const options = [
	{ value: "all", label: testText("All 4") },
	{ value: "cover", label: testText("Cover 2") },
	{ value: "logo", label: testText("Logo 2") },
] as const;

function Filter(props: { readonly overflow: "wrap" | "scroll" }) {
	const [value, setValue] = useState<undefined | (typeof options)[number]["value"]>("all");
	return (
		<ChipRadioGroup
			value={value}
			className="px-4"
			options={options}
			onChange={setValue}
			overflow={props.overflow}
			label={testText("Filter images")}
		/>
	);
}

describe("ChipRadioGroup", () => {
	it("checks the selected chip, names each radio by its label, and keeps a single tab stop", () => {
		render(<Filter overflow="scroll" />);

		expect(screen.getByRole("radiogroup", { name: "Filter images" })).toBeTruthy();
		expect(screen.getByRole("radio", { name: "All 4" }).getAttribute("aria-checked")).toBe("true");
		expect(screen.getByRole("radio", { name: "Cover 2" }).getAttribute("aria-checked")).toBe(
			"false",
		);
		expect(screen.getAllByRole("radio").filter((radio) => radio.tabIndex === 0)).toEqual([
			screen.getByRole("radio", { name: "All 4" }),
		]);
	});

	it("selects on click", () => {
		render(<Filter overflow="scroll" />);

		fireEvent.click(screen.getByRole("radio", { name: "Logo 2" }));

		expect(screen.getByRole("radio", { name: "Logo 2" }).getAttribute("aria-checked")).toBe("true");
	});
});
