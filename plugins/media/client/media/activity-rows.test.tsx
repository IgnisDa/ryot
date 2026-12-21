import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { getByRole, queryByText } from "@testing-library/dom";
import { act } from "react";

import {
	decodeEpisodicActivity,
	episodicFirstWatchDayRow,
} from "../../tests/client/episodic/activity-fixture";
import { episodicFixtureSchema } from "../../tests/client/episodic/schema-fixture";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { type MediaActivityRowRender, MediaActivityRows } from "./activity-rows";
import type { MediaActivityRowBase } from "./activity-timeline";

const adapter = { query: () => Effect.succeed({}) };

const watchDay = (number: number) => ({
	...episodicFirstWatchDayRow,
	episodeNumber: number,
	episodeId: `episode-${number}`,
	episodeName: `Episode ${number}`,
});

describe("activity timeline rendering", () => {
	it("summarises a long watch as ranges and reveals every episode on demand", () => {
		const episodes = [1, 2, 3, 4, 6].map(watchDay);
		const { unmount, container } = mountRyotClient(
			adapter,
			<episodicFixtureSchema.Activity
				compact
				entityId="media-1"
				refresh={() => undefined}
				state={episodicFixtureSchema.mapActivity(
					readyQueryResult(
						decodeEpisodicActivity({
							parentEvents: [],
							episodeEvents: [],
							episodeProgress: [],
							collectionEvents: [],
							watchDays: episodes.toReversed(),
						}),
					),
				)}
			/>,
		);

		expect(container.textContent).toContain("Played 5 episodes");
		expect(container.textContent).toContain("E1 – E4 and E6");
		expect(container.textContent).not.toContain("Episode 3");
		const toggle = getByRole(container, "button", { name: "Show 5 episodes" });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");

		clickRyotElement(toggle);

		expect(getByRole(container, "button", { name: "Hide episodes" })).toBeTruthy();
		expect(container.textContent).toContain("Episode 3");
		unmount();
	});
});

type Row = MediaActivityRowBase & { readonly label: string };

const row = (day: string): Row => ({
	type: "beat",
	dateKey: day,
	key: `beat-${day}`,
	label: `Logged ${day}`,
	occurredAt: `${day}T12:00:00.000Z`,
});

const render: MediaActivityRowRender<Row> = {
	segment: "watch",
	rowBody: () => null,
	rowSource: () => undefined,
	rowLabel: (entry) => entry.label,
	monthSummary: (rows) => `${rows.length} logs`,
};

const julyDays = ["2026-07-26", "2026-07-20", "2026-07-11", "2026-07-02"];
const juneDays = ["2026-06-28", "2026-06-21", "2026-06-14", "2026-06-07", "2026-06-01"];

const mountRows = (rows: readonly Row[], monthly: undefined | { readonly openNewest: boolean }) =>
	mountRyotClient(
		adapter,
		<MediaActivityRows compact rows={rows} render={render} monthly={monthly} />,
	).container;

afterEach(() => {
	document.body.innerHTML = "";
});

describe("monthly activity rows", () => {
	it("folds a long history into months with only the newest month open", () => {
		const container = mountRows([...julyDays, ...juneDays].map(row), { openNewest: true });

		const july = getByRole(container, "button", { name: /July 2026/ });
		const june = getByRole(container, "button", { name: /June 2026/ });
		expect(july.getAttribute("aria-expanded")).toBe("true");
		expect(june.getAttribute("aria-expanded")).toBe("false");
		expect(june.textContent).toContain("5 logs over 5 days");
		expect(queryByText(container, "Logged 2026-07-26")).not.toBeNull();
		expect(queryByText(container, "Logged 2026-06-28")).toBeNull();

		act(() => june.click());

		expect(june.getAttribute("aria-expanded")).toBe("true");
		expect(queryByText(container, "Logged 2026-06-28")).not.toBeNull();
	});
});
