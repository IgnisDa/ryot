import { describe, expect } from "bun:test";

import { testText } from "@ryot-app/kernel-messages/testing";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { fireEvent, screen } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import axe from "axe-core";
import { Effect } from "effect";
import { useState } from "react";

import { render } from "./i18n.test-support";
import { MultiSelect } from "./select";

const choices = [
	{ value: "work", label: testText("Work") },
	{ value: "home", label: testText("Home") },
];

function DefaultIconSelect() {
	const [selected, setSelected] = useState<ReadonlyArray<"work" | "home">>([]);
	return (
		<MultiSelect
			selected={selected}
			onChange={setSelected}
			label={testText("Categories")}
			choices={[{ value: "work" }, { value: "home" }]}
		/>
	);
}

function CategorySelect(props: { readonly variant?: "chip" | "field" }) {
	const [selected, setSelected] = useState<ReadonlyArray<string>>(["work"]);
	return (
		<MultiSelect
			checkIcon={null}
			closeIcon={null}
			choices={choices}
			searchIcon={null}
			chevronIcon={null}
			selected={selected}
			onChange={setSelected}
			variant={props.variant}
			label={testText("Categories")}
		/>
	);
}

const openOptions = () => fireEvent.click(screen.getByRole("combobox", { name: "Categories" }));

describe("MultiSelect", () => {
	it("names the trigger clear and the picker clear distinctly", () => {
		render(<CategorySelect />);
		openOptions();

		expect(screen.getByRole("button", { name: "Clear Categories" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Clear selections in Categories" })).toBeTruthy();
	});

	it("counts selections on a chip trigger that opens the same options", () => {
		render(<CategorySelect variant="chip" />);
		const chip = screen.getByRole("combobox", { name: "Categories" });
		expect(chip.textContent).toBe("Categories · 1");
		expect(screen.queryByRole("button", { name: "Clear Categories" })).toBeNull();

		openOptions();
		fireEvent.click(screen.getByRole("option", { name: "Home" }));

		expect(chip.textContent).toBe("Categories · 2");
	});

	it("clears the selection from inside the picker", () => {
		render(<CategorySelect />);
		openOptions();

		fireEvent.click(screen.getByRole("button", { name: "Clear selections in Categories" }));

		expect(screen.getByRole("option", { name: "Work" }).getAttribute("aria-selected")).toBe(
			"false",
		);
		expect(screen.queryByRole("button", { name: "Clear selections in Categories" })).toBeNull();
	});

	it.live(
		"passes an axe pass with its options open",
		() =>
			Effect.gen(function* () {
				render(<CategorySelect />);
				openOptions();

				const results = yield* Effect.promise(() =>
					axe.run(document.body, {
						rules: { region: { enabled: false }, "color-contrast": { enabled: false } },
					}),
				);

				expect(results.violations.map((violation) => violation.id)).toEqual([]);
			}),
		testTimeout,
	);

	it("draws default icons and returns the choice value type", () => {
		const { container } = render(<DefaultIconSelect />);
		expect(container.querySelector("svg")).not.toBeNull();

		openOptions();
		fireEvent.click(screen.getByRole("option", { name: "work" }));

		expect(screen.getByRole("option", { name: "work" }).getAttribute("aria-selected")).toBe("true");
	});
});
