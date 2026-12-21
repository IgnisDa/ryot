import { expect } from "bun:test";

import type {
	TrackerDefinition,
	TrackerRatings,
} from "@ryot-io/contract/modules/applications/trackers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import type { ReactNode } from "react";

import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { JournalHistory, JournalTimeline, ReturnSummary } from "./journal";
import type { TrackerRecordEntry } from "./records-service";

const definition: TrackerDefinition = {
	revision: 1,
	retired: false,
	id: "tracker-1",
	name: "Tracker",
	hintFieldId: null,
	itemName: "Subject",
	entryName: "Session",
	itemTypeId: "type-1",
	revisitFieldId: "again",
	fields: [
		{ id: "note", options: [], name: "Note", kind: "text", maximum: null, retired: false },
		{ id: "again", options: [], maximum: null, name: "Return", retired: false, kind: "boolean" },
		{ id: "rows", options: [], name: "Rated", maximum: null, retired: false, kind: "ratings" },
		{ id: "place", options: [], name: "Place", maximum: null, retired: false, kind: "location" },
	],
};

const row = (name: string, rating: null | number, again: null | boolean, favorite = false) => ({
	name,
	again,
	rating,
	favorite,
	id: name.toLowerCase(),
});

const entry = (
	id: string,
	occurredAt: string,
	answers: TrackerRecordEntry["answers"],
	localDate?: string,
): TrackerRecordEntry => ({
	id,
	answers,
	occurredAt,
	revision: 1,
	itemId: "alpha",
	itemName: "Alpha",
	trackerId: "tracker-1",
	...(localDate === undefined ? {} : { localDate }),
});

const ratings = (rows: TrackerRatings["rows"]): TrackerRatings => ({ rows, kind: "ratings" });

const section = (name: string) =>
	screen.getByRole("heading", { name }).parentElement ?? document.body;

const mount = (content: ReactNode) =>
	Effect.acquireRelease(
		Effect.sync(() =>
			mountHostedTestScreen(content, {
				layer: makeAuthenticatedApiStub(),
				query: () => Effect.succeed({ data: {} }),
			}),
		),
		(view) => Effect.promise(view.dispose),
	);

it.live(
	"groups entries by their recorded day and shows each rated row's opinion",
	() =>
		Effect.gen(function* () {
			yield* mount(
				<JournalTimeline
					compact
					showItem={false}
					onOpen={undefined}
					definition={definition}
					onShare={() => undefined}
					entries={[
						entry(
							"late",
							"2026-01-04T03:00:00.000Z",
							{ rows: ratings([row("Soup", 4, true, true), row("Tea", null, false)]) },
							"2026-01-03",
						),
					]}
				/>,
			);
			const day = yield* Effect.promise(() =>
				screen.findByRole("heading", { name: "Jan 3, 2026" }),
			);
			const group = day.parentElement ?? day;
			expect(within(group).getByText("Session")).toBeTruthy();
			expect(within(group).getByText("Rated")).toBeTruthy();
			expect(within(group).getByText("Favorite")).toBeTruthy();
			expect(within(group).getByText("Again")).toBeTruthy();
			expect(within(group).getByText("Not again")).toBeTruthy();
			expect(within(group).getByRole("img", { name: /4/ })).toBeTruthy();
			expect(within(group).queryByRole("button", { name: /^Edit/ })).toBeNull();
		}),
	testTimeout,
);

it.live(
	"offers sharing only for entries with an answer that can be shared",
	() =>
		Effect.gen(function* () {
			const shared: string[] = [];
			yield* mount(
				<JournalTimeline
					compact
					showItem
					onOpen={undefined}
					definition={definition}
					onShare={(chosen) => shared.push(chosen.id)}
					entries={[
						entry("noted", "2026-01-04T12:00:00.000Z", { note: "Busy" }),
						entry("private", "2026-01-03T12:00:00.000Z", {
							rows: ratings([row("Soup", 4, true)]),
							place: { latitude: 1, longitude: 2, kind: "location" },
						}),
					]}
				/>,
			);
			yield* Effect.promise(() => screen.findByText("Busy"));
			const buttons = screen.getAllByRole("button", { name: /^Share answers/ });
			expect(buttons).toHaveLength(1);
			fireEvent.click(buttons[0]);
			expect(shared).toEqual(["noted"]);
		}),
	testTimeout,
);

it.live(
	"limits history to yes answers, keeping entries without a location",
	() =>
		Effect.gen(function* () {
			const opened: string[] = [];
			yield* mount(
				<JournalHistory
					compact={false}
					definition={definition}
					onShare={() => undefined}
					onOpen={(chosen) => opened.push(chosen.id)}
					entries={[
						entry("yes", "2026-01-03T12:00:00.000Z", { again: true, note: "Went back" }),
						entry("no", "2026-01-02T12:00:00.000Z", {
							again: false,
							note: "Stayed away",
							place: { latitude: 1, longitude: 2, kind: "location" },
						}),
					]}
				/>,
			);
			const filter = yield* Effect.promise(() =>
				screen.findByRole("button", { name: "Show only entries answered yes to Return" }),
			);
			expect(screen.getByText("Stayed away")).toBeTruthy();
			fireEvent.click(filter);
			expect(filter.getAttribute("aria-pressed")).toBe("true");
			expect(screen.queryByText("Stayed away")).toBeNull();
			expect(screen.getByText("Went back")).toBeTruthy();
			fireEvent.click(screen.getByRole("button", { name: /^Edit Alpha/ }));
			expect(opened).toEqual(["yes"]);
		}),
	testTimeout,
);

it.live(
	"separates marked favorites from rows rated highly each visit, with each row's latest opinion",
	() =>
		Effect.gen(function* () {
			yield* mount(
				<ReturnSummary
					entries={[
						entry("third", "2026-01-05T12:00:00.000Z", {
							rows: ratings([row("Soup", 5, true), row("Bread", 3, null, true)]),
						}),
						entry("second", "2026-01-04T12:00:00.000Z", {
							rows: ratings([row("Tea", null, false), row("soup ", 4, null)]),
						}),
						entry("first", "2026-01-03T12:00:00.000Z", {
							rows: ratings([row("Tea", 2, true), row("Cake", 5, true)]),
						}),
					]}
				/>,
			);
			yield* Effect.promise(() => screen.findByRole("heading", { name: "Favorites" }));
			expect(within(section("Favorites")).getByText("Bread")).toBeTruthy();
			const loved = within(section("Rated highly each time"));
			expect(loved.getByText("Soup")).toBeTruthy();
			expect(loved.queryByText("Cake")).toBeNull();
			const repeated = within(section("Repeated"))
				.getAllByRole("listitem")
				.map((item) => item.textContent);
			expect(repeated).toHaveLength(2);
			expect(repeated[0]).toContain("Soup");
			expect(repeated[0]).toContain("2 times · last Jan 5, 2026");
			expect(repeated[1]).toContain("Tea");
			expect(repeated[1]).toContain("Not again");
			expect(within(section("Repeated")).getAllByRole("img")).toHaveLength(2);
		}),
	testTimeout,
);
