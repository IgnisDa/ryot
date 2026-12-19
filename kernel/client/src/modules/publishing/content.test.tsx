import { afterEach, expect, it } from "bun:test";

import type { PublishedItem } from "@ryot-io/contract/modules/publishing/schemas";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";

import { PageContent } from "./content";

afterEach(cleanup);

const row = (
	key: string,
	name: string,
	format: PublishedItem["format"],
	section = 0,
): PublishedItem => ({ key, name, format, section, image: null, detail: null });

it("keeps ordered steps and repeated entries intact while browsing another section", () => {
	render(
		<PageContent
			content={{
				title: "A weekend away",
				sections: [{ heading: "Route" }],
				items: [
					...["Station", "Bridge", "Park", "Canal", "Harbour"].map((name) =>
						row(name, name, "gallery"),
					),
					row("a", "Start", "sequence", 1),
					row("b", "Cross", "sequence", 1),
					row("c", "Start", "sequence", 1),
				],
			}}
		/>,
		{ wrapper: testI18nWrapper() },
	);
	const route = within(screen.getByRole("region", { name: "Route" }));
	fireEvent.click(screen.getByRole("button", { name: "Original order" }));
	fireEvent.click(screen.getByRole("button", { name: "Grid view" }));
	fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "park" } });
	expect(screen.queryByText("Station")).toBeNull();
	expect(screen.getByText("Park")).toBeDefined();
	expect(route.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
		"Start",
		"Cross",
		"Start",
	]);
});

it("formats approved answers and groups options under their field", () => {
	render(
		<PageContent
			content={{
				title: "At the station",
				items: [
					{ ...row("a", "Open", "boolean"), detail: "false" },
					{ ...row("b", "Choices", "multiple"), detail: "First" },
					{ ...row("c", "Choices", "multiple"), detail: "Second" },
					{ ...row("d", "Total", "number"), detail: "12500" },
				],
			}}
		/>,
		{ wrapper: testI18nWrapper() },
	);
	expect(screen.getByText("No")).toBeDefined();
	expect(screen.getByText("12,500")).toBeDefined();
	expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
		"Open",
		"Choices",
		"Total",
	]);
	expect(screen.getByText("Second")).toBeDefined();
});

it("keeps a gap between recorded dates and distinguishes a recorded zero", () => {
	render(
		<PageContent
			content={{
				title: "Daily totals",
				sections: [{ heading: "Activity", plot: { marks: ["bars"], emphasis: "peak" } }],
				items: [
					{ ...row("a", "2026-01-05", "daily", 1), value: 3 },
					{ ...row("b", "2026-01-01", "daily", 1), value: 0 },
					{ ...row("c", "2026-01-02", "daily", 1), value: 4 },
				],
			}}
		/>,
		{ wrapper: testI18nWrapper() },
	);
	expect(screen.getAllByRole("definition").map((d) => d.textContent)).toEqual(["7", "2"]);
	const chart = screen.getByTitle("Activity").getAttribute("srcdoc");
	expect(chart).toContain("left: 80%");
	expect(chart).toContain("left: 20%");
	expect(screen.queryByRole("table")).toBeNull();
});
