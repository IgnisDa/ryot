import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { SegmentedControl } from "./segmented-control";

const options = [
	{ value: "grid", label: testText("Grid view"), content: <span data-testid="grid-icon" /> },
	{ value: "list", label: testText("List view"), content: <span data-testid="list-icon" /> },
] as const;

describe("SegmentedControl", () => {
	it("checks only the selected option and names icon-only options by their label", () => {
		render(
			<SegmentedControl
				value="grid"
				options={options}
				onChange={() => {}}
				label={testText("Saved view layout")}
			/>,
		);

		const group = screen.getByRole("radiogroup", { name: "Saved view layout" });
		expect(group.contains(screen.getByTestId("grid-icon"))).toBe(true);
		expect(screen.getByRole("radio", { name: "Grid view" }).getAttribute("aria-checked")).toBe(
			"true",
		);
		expect(screen.getByRole("radio", { name: "List view" }).getAttribute("aria-checked")).toBe(
			"false",
		);
	});

	it("reports the clicked value", () => {
		const selected: string[] = [];
		render(
			<SegmentedControl
				value="grid"
				options={options}
				label={testText("Saved view layout")}
				onChange={(value) => selected.push(value)}
			/>,
		);

		const list = screen.getByRole("radio", { name: "List view" });
		fireEvent.click(list);

		expect(selected).toEqual(["list"]);
	});

	it("fits its options unless asked to fill, and never squeezes a filled option below its label", () => {
		const { rerender } = render(
			<SegmentedControl
				value="grid"
				options={options}
				onChange={() => {}}
				label={testText("Layout")}
			/>,
		);
		const group = screen.getByRole("radiogroup", { name: "Layout" });
		const grid = screen.getByRole("radio", { name: "Grid view" });
		expect(group.classList.contains("w-fit")).toBe(true);
		expect(group.classList.contains("w-full")).toBe(false);
		expect(grid.classList.contains("flex-1")).toBe(false);
		expect(grid.classList.contains("shrink-0")).toBe(true);
		expect(grid.classList.contains("min-w-8")).toBe(true);

		rerender(
			<SegmentedControl
				fill
				value="grid"
				options={options}
				onChange={() => {}}
				label={testText("Layout")}
			/>,
		);
		expect(group.classList.contains("w-full")).toBe(true);
		expect(group.classList.contains("w-fit")).toBe(false);
		expect(grid.classList.contains("flex-1")).toBe(true);
		expect(grid.classList.contains("shrink-0")).toBe(false);
		expect(grid.classList.contains("min-w-8")).toBe(false);
	});

	it("replaces the default option sizing with an override", () => {
		render(
			<SegmentedControl
				value="grid"
				options={options}
				onChange={() => {}}
				optionClassName="w-12"
				label={testText("Layout")}
			/>,
		);
		const grid = screen.getByRole("radio", { name: "Grid view" });
		expect(grid.classList.contains("w-12")).toBe(true);
		expect(grid.classList.contains("min-w-8")).toBe(false);
		expect(grid.classList.contains("px-3")).toBe(false);
	});
});
