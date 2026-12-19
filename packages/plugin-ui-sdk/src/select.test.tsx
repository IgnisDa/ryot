import { describe, expect } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import * as axe from "axe-core";
import { Effect } from "effect";
import { useState } from "react";

import { render } from "./i18n.test-support";
import { MultiSelect, Select } from "./select";

const choices = [
	{ value: "default", label: testText("Provider default") },
	{ value: "es", hint: testText("es"), label: testText("Spanish") },
	{ value: "fr", hint: testText("fr"), label: testText("French") },
];

function LanguageSelect() {
	const [value, setValue] = useState("default");
	return (
		<Select
			value={value}
			choices={choices}
			onChange={setValue}
			label={testText("Metadata language")}
		/>
	);
}

const openOptions = () =>
	fireEvent.click(screen.getByRole("combobox", { name: "Metadata language: Provider default" }));

describe("Select", () => {
	it("names the trigger with the selected label and commits a choice on press", () => {
		render(<LanguageSelect />);
		openOptions();

		fireEvent.pointerDown(screen.getByRole("option", { name: "Spanish" }), {
			pointerType: "mouse",
		});
		fireEvent.click(screen.getByRole("option", { name: "Spanish" }));

		expect(screen.queryByRole("listbox")).toBeNull();
		expect(screen.getByRole("combobox", { name: "Metadata language: Spanish" })).toBeTruthy();
	});

	it("keeps the saved value while arrow keys move the highlight", () => {
		render(<LanguageSelect />);
		openOptions();

		fireEvent.keyDown(screen.getByRole("option", { name: "Provider default" }), {
			key: "ArrowDown",
		});

		expect(screen.getByRole("listbox")).toBeTruthy();
		expect(screen.getByRole("option", { name: "Spanish" }).getAttribute("aria-selected")).toBe(
			"false",
		);
	});

	it("marks only the selected choice as checked", () => {
		render(<LanguageSelect />);
		openOptions();

		expect(
			screen.getByRole("option", { name: "Provider default" }).getAttribute("aria-selected"),
		).toBe("true");
		expect(screen.getByRole("option", { name: "French" }).getAttribute("aria-selected")).toBe(
			"false",
		);
	});

	it.live(
		"passes an axe pass with its options modal open",
		() =>
			Effect.gen(function* () {
				render(<LanguageSelect />);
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
});

describe("compact Select", () => {
	it("shows the current choice and changes it from a compact listbox", () => {
		const changes: string[] = [];
		render(
			<Select
				value="day"
				variant="compact"
				label={testText("Group by")}
				onChange={(value) => changes.push(value)}
				choices={[
					{ value: "day", label: testText("Day") },
					{ value: "week", label: testText("Week") },
				]}
			/>,
		);
		const trigger = screen.getByRole("combobox", { name: "Group by: Day" });
		fireEvent.click(trigger);
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		const items = screen.getAllByRole("option");
		expect(items.map((item) => [item.textContent, item.getAttribute("aria-selected")])).toEqual([
			["Day", "true"],
			["Week", "false"],
		]);
		fireEvent.pointerDown(screen.getByRole("option", { name: "Week" }), { pointerType: "mouse" });
		fireEvent.click(screen.getByRole("option", { name: "Week" }));
		expect(changes).toEqual(["week"]);
		expect(screen.queryByRole("listbox")).toBeNull();
	});
});

const categories = [
	{ value: "work", label: testText("Work") },
	{ value: "home", label: testText("Home") },
];

function CategorySelect(props: { readonly variant?: "chip" | "field" }) {
	const [selected, setSelected] = useState<ReadonlyArray<string>>(["work"]);
	return (
		<MultiSelect
			selected={selected}
			choices={categories}
			onChange={setSelected}
			variant={props.variant}
			label={testText("Categories")}
		/>
	);
}

const openCategories = () => fireEvent.click(screen.getByRole("combobox", { name: "Categories" }));

describe("MultiSelect", () => {
	it("names the trigger clear and the picker clear distinctly", () => {
		render(<CategorySelect />);
		openCategories();

		expect(screen.getByRole("button", { name: "Clear Categories" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Clear selections in Categories" })).toBeTruthy();
	});

	it("counts selections on a chip trigger that opens the same options", () => {
		render(<CategorySelect variant="chip" />);
		const chip = screen.getByRole("combobox", { name: "Categories" });
		expect(chip.textContent).toBe("Categories (1)");
		expect(screen.queryByRole("button", { name: "Clear Categories" })).toBeNull();

		openCategories();
		fireEvent.click(screen.getByRole("option", { name: "Home" }));

		expect(chip.textContent).toBe("Categories (2)");
	});

	it("clears the selection from inside the picker", () => {
		render(<CategorySelect />);
		openCategories();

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
				openCategories();

				const results = yield* Effect.promise(() =>
					axe.run(document.body, {
						rules: { region: { enabled: false }, "color-contrast": { enabled: false } },
					}),
				);

				expect(results.violations.map((violation) => violation.id)).toEqual([]);
			}),
		testTimeout,
	);
});
