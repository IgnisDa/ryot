import { afterEach, expect } from "bun:test";

import type {
	PublishedColumn,
	PublishedContent,
	PublishedSection,
} from "@ryot-io/contract/modules/publishing/schemas";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";

import { PageContent } from "./page";
import type { PageActions } from "./sections";

afterEach(cleanup);

const columns: readonly PublishedColumn[] = [
	{ id: "year", type: "year", label: { en: "Year", de: "Jahr" } },
	{ id: "pages", type: "number", label: "Pages" },
	{ id: "done", type: "boolean", label: "Finished" },
	{ id: "mood", type: "enum", label: "Mood", choices: { calm: { en: "Calm" } } },
];
const section = (rest: Partial<PublishedSection>): PublishedSection => ({
	items: [],
	next: null,
	columns: [],
	kind: "list",
	id: "section",
	...rest,
});
const item = (key: string, name = key, rest = {}) => ({
	key,
	name,
	values: {},
	image: null,
	...rest,
});

const mount = (sections: readonly PublishedSection[], actions?: PageActions) => {
	const content: PublishedContent = {
		sections,
		cover: null,
		byline: "Maya",
		title: "My page",
		accent: "default",
	};
	render(<PageContent compact={false} content={content} {...(actions ? { actions } : {})} />, {
		wrapper: testI18nWrapper(),
	});
};

it("shows values the way their field means them and leaves out empty sections", () => {
	mount([
		section({
			columns,
			show: "table",
			heading: "Books",
			items: [
				item("a", "Piranesi", { values: { year: 2020, done: true, pages: 1272, mood: "calm" } }),
				item("b", "The Hobbit", { values: { year: 1937 } }),
			],
		}),
		section({ id: "empty", heading: "Nothing here" }),
	]);
	expect(screen.getByRole("heading", { level: 1, name: "My page" })).toBeTruthy();
	expect(screen.getByText("By Maya")).toBeTruthy();
	expect(screen.getAllByRole("columnheader").map(({ textContent }) => textContent)).toEqual([
		"Name",
		"Year",
		"Pages",
		"Finished",
		"Mood",
	]);
	const [, first] = screen.getAllByRole("row");
	expect(first.textContent).toContain("2020");
	expect(first.textContent).toContain("1,272");
	expect(first.textContent).toContain("Calm");
	expect(screen.queryByText("Nothing here")).toBeNull();
});

it("numbers the parts of an item in their own order", () => {
	mount([
		section({
			kind: "item",
			columns: [{ id: "exercises", type: "text-list", label: "Exercises" }],
			items: [
				item("routine", "Push day"),
				...["Bench press", "Dip", "Bench press"].map((name, index) =>
					item(String(index), name, { part: "exercises" }),
				),
			],
		}),
	]);
	expect(screen.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([
		"1Bench press",
		"2Dip",
		"3Bench press",
	]);
});

it.live("searches the whole list, not only the part that has loaded", () =>
	Effect.gen(function* () {
		const asked: string[] = [];
		const opened: string[] = [];
		mount([section({ next: "b", items: [item("a", "Piranesi"), item("b", "The Hobbit")] })], {
			open: (_section, { name }) => opened.push(name),
			more: (id, after) => {
				asked.push(after);
				return Effect.succeed(
					after === "b"
						? { next: "c", section: id, items: [item("c", "Circe")] }
						: { next: null, section: id, items: [item("d", "Dune")] },
				);
			},
		});
		fireEvent.change(screen.getByRole("searchbox"), { target: { value: "dune" } });
		const found = yield* Effect.promise(() => screen.findByRole("button", { name: /Dune/ }));
		expect(asked).toEqual(["b", "c"]);
		expect(within(screen.getByRole("list")).getAllByRole("button")).toHaveLength(1);
		fireEvent.click(found);
		expect(opened).toEqual(["Dune"]);
	}),
);
