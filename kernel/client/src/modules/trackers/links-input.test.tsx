import { expect } from "bun:test";

import type { HistoryRow } from "@ryot-io/contract/modules/applications/history";
import type { TrackerLinks } from "@ryot-io/contract/modules/applications/trackers";
import { assert } from "@ryot-io/testing/assert";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { type ReactNode, useState } from "react";

import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import type { HistoryInput } from "#/modules/history/service";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { LinkedTimeline, LinksInput } from "./links-input";

const entry = (key: string, title: string, localDate: string): HistoryRow => ({
	key,
	title,
	localDate,
	details: [],
	dateOnly: true,
	label: "Visits",
	href: `/e/${key}`,
	source: "recorded",
	occurredAt: `${localDate}T00:00:00.000Z`,
});

const rows = [
	entry("harbor", "Harbor walk", "2026-10-20"),
	entry("market", "Market", "2026-10-02"),
	entry("museum", "Museum", "2026-09-12"),
];

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const mount = (children: ReactNode) => {
	const reads: HistoryInput[] = [];
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>{children}</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			routes: { "/e/harbor": <p>Harbor walk page</p> },
			layer: makeAuthenticatedApiStub({
				applications: {
					history: (_scope, request) =>
						Effect.sync(() => {
							reads.push(request.query);
							const key = request.query.key;
							return {
								nextCursor: null,
								entries: key === undefined ? rows : rows.filter((row) => row.key === key),
							};
						}),
				},
			}),
		},
	);
	return { view, reads };
};

function Harness(props: {
	readonly disabled?: boolean;
	readonly initial: undefined | TrackerLinks;
	readonly changes: (undefined | TrackerLinks)[];
}) {
	const [value, setValue] = useState(props.initial);
	return (
		<LinksInput
			value={value}
			disabled={props.disabled === true}
			onChange={(next) => {
				props.changes.push(next);
				setValue(next);
			}}
		/>
	);
}

it.live("links only the entries picked and unlinks them", () =>
	Effect.gen(function* () {
		const changes: (undefined | TrackerLinks)[] = [];
		const { view } = mount(
			<Harness
				changes={changes}
				initial={{ kind: "links", entries: [{ key: "museum", title: "Museum" }] }}
			/>,
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: /^Market/ })));
		expect(screen.queryByRole("button", { name: /^Museum/ })).toBeNull();
		expect(changes).toEqual([
			{
				kind: "links",
				entries: [
					{ key: "museum", title: "Museum" },
					{ key: "market", title: "Market" },
				],
			},
		]);
		fireEvent.click(screen.getByRole("button", { name: "Remove Museum" }));
		fireEvent.click(screen.getByRole("button", { name: "Remove Market" }));
		expect(changes.slice(1)).toEqual([
			{ kind: "links", entries: [{ key: "market", title: "Market" }] },
			undefined,
		]);
	}),
);

it.live("suggests entries from the chosen dates without linking them", () =>
	Effect.gen(function* () {
		const changes: (undefined | TrackerLinks)[] = [];
		const { view } = mount(<Harness changes={changes} initial={undefined} />);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Harbor walk/ }));
		fireEvent.change(screen.getByLabelText(/^From/), { target: { value: "2026-10-01" } });
		fireEvent.change(screen.getByLabelText(/^To/), { target: { value: "2026-10-31" } });
		expect(screen.getByRole("heading", { name: "Entries from these dates" })).toBeTruthy();
		expect(screen.getByRole("button", { name: /^Harbor walk/ })).toBeTruthy();
		expect(screen.getByRole("button", { name: /^Market/ })).toBeTruthy();
		expect(screen.queryByRole("button", { name: /^Museum/ })).toBeNull();
		expect(changes).toEqual([]);
	}),
);

it.live("previews linked entries without reading history", () =>
	Effect.gen(function* () {
		const { view, reads } = mount(
			<Harness
				disabled
				changes={[]}
				initial={{ kind: "links", entries: [{ key: "museum", title: "Museum" }] }}
			/>,
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByText("Museum"));
		expect(screen.queryByRole("searchbox")).toBeNull();
		expect(screen.queryByRole("button", { name: "Remove Museum" })).toBeNull();
		expect(reads).toEqual([]);
	}),
);

it.live("shows linked entries in date order and leads to each one", () =>
	Effect.gen(function* () {
		const { view } = mount(
			<LinkedTimeline
				entries={[
					{ key: "harbor", title: "Harbor walk" },
					{ key: "gone", title: "Old trip" },
					{ key: "museum", title: "Museum" },
				]}
			/>,
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const museum = yield* Effect.promise(() => screen.findByRole("link", { name: "Museum" }));
		const harbor = screen.getByRole("link", { name: "Harbor walk" });
		expect(museum.compareDocumentPosition(harbor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(harbor.getAttribute("href")).toBe("/e/harbor");
		const removed = screen
			.getByRole("heading", { name: "No longer in history" })
			.closest("section");
		assert(removed !== null);
		expect(within(removed).getByText("Old trip")).toBeTruthy();
		fireEvent.click(harbor);
		yield* Effect.promise(() => waitFor(() => screen.getByText("Harbor walk page")));
	}),
);
