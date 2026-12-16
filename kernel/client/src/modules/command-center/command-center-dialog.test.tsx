import { describe, expect } from "bun:test";

import { testFormatters, testText } from "@ryot-io/kernel-messages/testing";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { useState } from "react";

import { CommandCenterDialog } from "#/modules/command-center/command-center-dialog";
import type {
	CommandFilter,
	CommandGroup,
	CommandOption,
	CommandResults,
} from "#/modules/command-center/model";
import { TestKernelI18nProvider } from "#/modules/i18n/provider.test-support";

const option = (
	id: string,
	label: string,
	extra: Pick<CommandOption, "art"> = {},
): CommandOption => ({
	id,
	label,
	scope: null,
	icon: "list",
	group: "Go to",
	href: `/${id}`,
	...extra,
});

const groups: readonly CommandGroup[] = [
	{
		count: 7,
		key: "top",
		heading: "Top results",
		options: [option("a", "Alpha"), option("b", "Beta")],
	},
	{ key: "pages", heading: "Pages", options: [option("c", "Gamma")] },
];

const filters: readonly CommandFilter[] = [
	{ key: "all", label: testText("All") },
	{ count: 4, key: "tasks", label: testText("Tasks") },
	{ count: 1, key: "pages", label: testText("Pages") },
];

const results = (overrides: Partial<CommandResults> = {}): CommandResults => ({
	groups,
	failed: [],
	filters: [],
	empty: false,
	filter: "all",
	...overrides,
});

function Harness(props: {
	readonly stale?: boolean;
	readonly asked?: string[];
	readonly added?: string[];
	readonly pending?: boolean;
	readonly closed?: string[];
	readonly retried?: string[];
	readonly selected?: string[];
	readonly filtered?: string[];
	readonly widened?: boolean[];
	readonly initialQuery?: string;
	readonly results: CommandResults;
	readonly failed?: readonly string[];
}) {
	const [query, setQuery] = useState(props.initialQuery ?? "");
	const [filter, setFilter] = useState(props.results.filter);
	const [everywhere, setEverywhere] = useState(false);
	return (
		<TestKernelI18nProvider>
			<CommandCenterDialog
				query={query}
				onQueryChange={setQuery}
				failed={props.failed ?? []}
				stale={props.stale ?? false}
				pending={props.pending ?? false}
				results={{ ...props.results, filter }}
				onRetry={() => props.retried?.push("retry")}
				onClose={() => props.closed?.push("closed")}
				onSelect={(picked) => props.selected?.push(picked.href)}
				onAdd={props.added ? () => props.added?.push(query) : undefined}
				onFilterChange={(next) => {
					props.filtered?.push(next);
					setFilter(next);
				}}
				ask={
					props.asked === undefined
						? undefined
						: { text: query.trim(), onAsk: () => props.asked?.push(query.trim()) }
				}
				everywhere={
					props.widened === undefined
						? undefined
						: {
								active: everywhere,
								onChange: (next) => {
									props.widened?.push(next);
									setEverywhere(next);
								},
							}
				}
			/>
		</TestKernelI18nProvider>
	);
}

const input = () => screen.getByRole("combobox");
const chip = () => screen.getByRole("button", { name: "Everywhere" });
const activeLabel = () => {
	const id = input().getAttribute("aria-activedescendant");
	return id === null ? null : document.getElementById(id)?.textContent;
};

describe("command center dialog", () => {
	it.live("offers an add action without any saved views and selects it before Ask", () =>
		Effect.gen(function* () {
			const added: string[] = [];
			render(
				<Harness
					asked={[]}
					added={added}
					initialQuery="example"
					results={results({ groups: [], empty: true })}
				/>,
			);
			yield* Effect.promise(() =>
				waitFor(() => expect(activeLabel()).toBe('Find "example" to add')),
			);
			fireEvent.keyDown(input(), { key: "Enter" });
			yield* Effect.promise(() => waitFor(() => expect(added).toEqual(["example"])));
		}),
	);
	it.live("exposes a combobox controlling a listbox of grouped options", () =>
		Effect.gen(function* () {
			render(<Harness results={results()} />);

			const listbox = screen.getByRole("listbox");
			expect(input().getAttribute("aria-controls")).toBe(listbox.id);
			expect(screen.getAllByRole("option").map(({ textContent }) => textContent)).toEqual([
				"Alpha",
				"Beta",
				"Gamma",
			]);
			const top = screen.getByRole("group", { name: "Top results" });
			expect(within(top).getAllByRole("option")).toHaveLength(2);
			expect(within(top).getByText("7")).toBeTruthy();
			expect(activeLabel()).toBe("Alpha");
			yield* Effect.promise(() =>
				waitFor(() => expect(document.activeElement === input()).toBe(true)),
			);
		}),
	);

	it("offers asking the assistant after the results without taking the default", () => {
		const asked: string[] = [];
		const selected: string[] = [];
		render(
			<Harness asked={asked} selected={selected} results={results()} initialQuery="what's next" />,
		);

		expect(activeLabel()).toBe("Alpha");
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		expect(activeLabel()).toBe(`Ask Ryo "what's next"`);
		fireEvent.keyDown(input(), { key: "Enter" });
		expect(asked).toEqual(["what's next"]);
		expect(selected).toEqual([]);
	});

	it("moves the active option with the arrow keys", () => {
		render(<Harness results={results()} />);

		fireEvent.keyDown(input(), { key: "ArrowDown" });
		expect(activeLabel()).toBe("Beta");
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		expect(activeLabel()).toBe("Gamma");
		fireEvent.keyDown(input(), { key: "ArrowUp" });
		expect(activeLabel()).toBe("Beta");
	});

	it("keeps the highlighted option while it stays in the results", () => {
		const { rerender } = render(<Harness results={results()} />);
		fireEvent.keyDown(input(), { key: "ArrowDown" });

		rerender(
			<Harness
				results={results({
					groups: [
						{
							key: "top",
							heading: "Top results",
							options: [option("d", "Delta"), option("b", "Beta")],
						},
					],
				})}
			/>,
		);
		expect(activeLabel()).toBe("Beta");

		rerender(
			<Harness
				results={results({
					groups: [{ key: "top", heading: "Top results", options: [option("d", "Delta")] }],
				})}
			/>,
		);
		expect(activeLabel()).toBe("Delta");
	});

	it("activates the active option on Enter and on click", () => {
		const selected: string[] = [];
		render(<Harness selected={selected} results={results()} />);

		fireEvent.keyDown(input(), { key: "ArrowDown" });
		fireEvent.keyDown(input(), { key: "Enter" });
		fireEvent.click(screen.getByRole("option", { name: "Gamma" }));

		expect(selected).toEqual(["/b", "/c"]);
	});

	it("closes on Escape", () => {
		const closed: string[] = [];
		render(<Harness closed={closed} results={results()} />);

		fireEvent.keyDown(input(), { key: "Escape" });

		expect(closed).toEqual(["closed"]);
	});

	it.live("returns focus to the search after changing the filter", () =>
		Effect.gen(function* () {
			const filtered: string[] = [];
			render(<Harness initialQuery="da" filtered={filtered} results={results({ filters })} />);

			fireEvent.click(screen.getByRole("radio", { name: "Tasks (4)" }));

			expect(filtered).toEqual(["tasks"]);
			expect(screen.getByRole("radio", { name: "Tasks (4)" }).getAttribute("aria-checked")).toBe(
				"true",
			);
			yield* Effect.promise(() =>
				waitFor(() => expect(document.activeElement === input()).toBe(true)),
			);
		}),
	);

	it("marks the search busy and offers one retry for every failed view", () => {
		const retried: string[] = [];
		const { rerender } = render(
			<Harness stale pending initialQuery="da" results={results()} failed={["Journals"]} />,
		);

		expect(input().getAttribute("aria-busy")).toBe("true");
		expect(screen.queryByText(/Couldn't search/)).toBeNull();

		rerender(
			<Harness
				initialQuery="da"
				retried={retried}
				results={results()}
				failed={["Journals", "Items"]}
			/>,
		);
		expect(
			screen.getByText(`Couldn't search ${testFormatters.list().format(["Journals", "Items"])}.`),
		).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));

		expect(retried).toEqual(["retry"]);
	});

	it("shows the empty state above the remaining actions", () => {
		render(
			<Harness added={[]} initialQuery="zzz" results={results({ groups: [], empty: true })} />,
		);

		expect(screen.getByRole("status").textContent).toBe('No matches for "zzz"');
		expect(screen.getAllByRole("option").map(({ textContent }) => textContent)).toEqual([
			'Find "zzz" to add',
		]);
	});

	it.live("widens the search from the actions and narrows it again from the chip", () =>
		Effect.gen(function* () {
			const widened: boolean[] = [];
			render(
				<Harness
					added={[]}
					widened={widened}
					initialQuery="dune"
					results={results({ groups: [], empty: true })}
				/>,
			);

			expect(chip().getAttribute("aria-pressed")).toBe("false");
			expect(
				within(screen.getByRole("group", { name: "Actions" }))
					.getAllByRole("option")
					.map(({ textContent }) => textContent),
			).toEqual(['Find "dune" to add', 'Search everywhere for "dune"']);
			fireEvent.keyDown(input(), { key: "ArrowDown" });
			fireEvent.keyDown(input(), { key: "Enter" });

			expect(widened).toEqual([true]);
			expect(chip().getAttribute("aria-pressed")).toBe("true");
			expect(screen.queryByRole("option", { name: 'Search everywhere for "dune"' })).toBeNull();
			fireEvent.click(chip());
			expect(widened).toEqual([true, false]);
			yield* Effect.promise(() =>
				waitFor(() => expect(document.activeElement === input()).toBe(true)),
			);
		}),
	);

	it("adds its own actions group and no chip only when there is somewhere wider", () => {
		const { rerender } = render(<Harness widened={[]} initialQuery="dune" results={results()} />);

		expect(screen.getByRole("group", { name: "Actions" })).toBeTruthy();
		rerender(<Harness initialQuery="dune" results={results()} />);
		expect(screen.queryByRole("group", { name: "Actions" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Everywhere" })).toBeNull();
	});

	it("renders remote art only for http(s) images and without a referrer", () => {
		const { container } = render(
			<Harness
				results={results({
					groups: [
						{
							key: "top",
							heading: "Top results",
							options: [
								option("safe", "Safe", {
									art: { image: { type: "remote", url: "https://example.com/a.jpg" } },
								}),
								option("unsafe", "Unsafe", {
									art: { image: { type: "remote", url: "javascript:alert(1)" } },
								}),
							],
						},
					],
				})}
			/>,
		);

		const images = [...container.ownerDocument.querySelectorAll("img")];
		expect(images.map((image) => image.getAttribute("src"))).toEqual(["https://example.com/a.jpg"]);
		expect(images[0]?.getAttribute("referrerpolicy")).toBe("no-referrer");
	});
});
