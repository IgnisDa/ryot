import { expect } from "bun:test";

import type { HistoryRow, Journal } from "@ryot-io/contract/modules/applications/history";
import { assert } from "@ryot-io/testing/assert";
import { fireEvent, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";
import { PhotoImages } from "#/modules/trackers/photo-service";

import { JournalFeed } from "./journal-feed";

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const row = (key: string, overrides: Partial<HistoryRow> = {}): HistoryRow => ({
	key,
	item: null,
	href: null,
	title: key,
	event: null,
	details: [],
	label: "Walk",
	dateOnly: true,
	source: "recorded",
	localDate: "2024-03-04",
	occurredAt: "2024-03-04T00:00:00.000Z",
	...overrides,
});

const mountFeed = (journal: Journal) => {
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<div data-testid="feed">
				<JournalFeed journal={journal} />
			</div>
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: Layer.mergeAll(
				makeApplicationsApi({
					photo: () => Effect.succeed({ data: "cGhvdG8=", mime: "image/jpeg" as const }),
				}),
				Layer.succeed(PhotoImages, {
					copy: () => Effect.die("unused"),
					thumbnail: () => Effect.die("unused"),
				}),
			),
		},
	);
	return view;
};

const ongoing = (entityId: string, name: string, url?: string) => ({
	name,
	entityId,
	progress: null,
	image: url === undefined ? null : { url, type: "remote" as const },
});

const jacket = (link: undefined | HTMLElement) =>
	link?.querySelector<HTMLElement>("[aria-hidden='true']");

it.live("renders nothing for an empty journal", () =>
	Effect.gen(function* () {
		const view = mountFeed({ recent: [], ongoing: [], memories: [] });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const feed = yield* Effect.promise(() => screen.findByTestId("feed"));
		expect(feed.childElementCount).toBe(0);
	}),
);

it.live("links ongoing items with their progress and falls back for missing covers", () =>
	Effect.gen(function* () {
		const view = mountFeed({
			recent: [],
			memories: [],
			ongoing: [
				{
					progress: 42,
					entityId: "entity/1",
					name: "Harbor lights",
					image: { type: "remote", url: "https://example.com/cover.jpg" },
				},
				{
					progress: null,
					name: "Quiet field",
					entityId: "entity-2",
					image: { type: "remote", url: "javascript:alert(1)" },
				},
			],
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const rail = yield* Effect.promise(() => screen.findByRole("list", { name: "Continue" }));
		const harbor = within(rail).getByRole("link", { name: /Harbor lights/ });
		expect(harbor.getAttribute("href")).toBe("/e/entity%2F1");
		const progress = within(harbor).getByRole("progressbar", { name: "Progress" });
		expect(progress.getAttribute("aria-valuenow")).toBe("42");
		expect(progress.getAttribute("aria-valuetext")).toBe("42%");
		const quiet = within(rail).getByRole("link", { name: /Quiet field/ });
		expect(within(quiet).queryByRole("progressbar")).toBeNull();
		expect([...rail.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual([
			"https://example.com/cover.jpg",
		]);
	}),
);

it.live("draws a titled jacket by title when art is missing or fails to load", () =>
	Effect.gen(function* () {
		const view = mountFeed({
			recent: [],
			memories: [],
			ongoing: [
				ongoing("a", "Quiet field"),
				ongoing("b", "Quiet field"),
				ongoing("c", "Harbor lights", "https://example.com/broken.jpg"),
			],
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const rail = yield* Effect.promise(() => screen.findByRole("list", { name: "Continue" }));
		const [first, second] = within(rail).getAllByRole("link", { name: "Quiet field" });
		expect(jacket(first)?.textContent).toBe("Quiet field");
		expect(jacket(first)?.getAttribute("style")).toBe(jacket(second)?.getAttribute("style") ?? "");

		fireEvent.click(screen.getByRole("button", { name: "See all" }));
		const harbor = within(rail).getByRole("link", { name: "Harbor lights" });
		const image = harbor.querySelector("img");
		assert(image !== null);
		fireEvent.error(image);
		expect(harbor.querySelector("img")).toBeNull();
		expect(jacket(harbor)?.textContent).toBe("Harbor lights");
	}),
);

it.live("shows recent moments with details and photos, and only new memories", () =>
	Effect.gen(function* () {
		const morning = row("walk/1", {
			title: "Morning loop",
			photoIds: ["photo-1"],
			details: [{ value: "4 km", label: "Distance" }],
		});
		const view = mountFeed({
			ongoing: [],
			recent: [morning],
			memories: [morning, row("walk/0", { title: "Lake path", localDate: "2023-03-04" })],
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const recent = yield* Effect.promise(() => screen.findByRole("list", { name: "Recently" }));
		expect(within(recent).getByRole("link", { name: "Morning loop" }).getAttribute("href")).toBe(
			"/history?key=walk%2F1",
		);
		expect(within(recent).getByText("Distance").nextElementSibling?.textContent).toBe("4 km");
		expect(within(recent).getByText("March 4, 2024").getAttribute("datetime")).toBe("2024-03-04");
		yield* Effect.promise(() => within(recent).findByRole("button", { name: "Photo 1 of 1" }));
		expect(screen.getByRole("link", { name: "All history" }).getAttribute("href")).toBe("/history");

		const memories = screen.getByRole("list", { name: "Looking back" });
		expect(
			within(memories)
				.getAllByRole("link")
				.map((link) => link.textContent),
		).toEqual(["Lake path"]);
		expect(within(memories).getByText("March 4, 2023")).toBeTruthy();
	}),
);

it.live("leads with the note and distinguishes yes or no answers from typed words", () =>
	Effect.gen(function* () {
		const view = mountFeed({
			ongoing: [],
			memories: [],
			recent: [
				row("note", {
					title: "2026-12-14",
					details: [{ label: "Note", format: "note", value: "First light" }],
				}),
				row("walk", {
					details: [
						{ value: "false", label: "Returned", format: "boolean" },
						{ value: "true", label: "Comment" },
					],
				}),
			],
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("link", { name: "First light" }));
		expect(screen.queryByText("2026-12-14")).toBeNull();
		expect(screen.getByText("Returned").nextElementSibling?.textContent).toBe("No");
		expect(screen.getByText("Comment").nextElementSibling?.textContent).toBe("true");
	}),
);
it.live("shows weekly categories and recorded units, with no guessed unit for other readings", () =>
	Effect.gen(function* () {
		const view = mountFeed({
			ongoing: [],
			memories: [],
			totals: [{ count: 8, label: "Walks" }],
			days: [
				{ count: 8, date: "2024-03-04" },
				{ count: 0, date: "2024-03-03" },
			],
			recent: [
				row("reading", {
					details: [
						{ unit: "cm", label: "Depth", value: "4.500", format: "number" },
						{ value: "42", label: "Score", format: "number" },
					],
				}),
			],
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByText("4.5 cm"));
		expect(screen.getByText("Score").nextElementSibling?.textContent).toBe("42");
		expect(screen.getByText("Active days").nextElementSibling?.textContent).toBe("1");
		expect(screen.getByText("Walks").nextElementSibling?.textContent).toBe("8");
	}),
);
it.live("separates recommendations, trending and past activity", () =>
	Effect.gen(function* () {
		const view = mountFeed({
			recent: [],
			ongoing: [],
			memories: [],
			trending: [ongoing("b", "Park")],
			revisit: [ongoing("c", "Harbor")],
			suggestions: [ongoing("a", "Orchard")],
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() =>
			screen.findByRole("heading", { name: "Based on your recent completions" }),
		);
		expect(screen.queryByText("Trending")).toBeNull();
		expect(screen.getByRole("radio", { name: "Today", checked: true })).toBeDefined();
		fireEvent.click(screen.getByRole("radio", { name: "Discover" }));
		expect(screen.getByRole("radio", { checked: true, name: "Discover" })).toBeDefined();
		expect(screen.getByRole("heading", { name: "Trending" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Rediscover" })).toBeTruthy();
	}),
);
