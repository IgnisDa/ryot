import { expect } from "bun:test";

import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { fireEvent, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { TrackerList } from "./tracker-list";

const tracker = (id: string, name: string, retired: boolean): TrackerDefinition => ({
	id,
	name,
	retired,
	revision: 1,
	entryName: "Note",
	hintFieldId: null,
	itemName: "Subject",
	itemTypeId: "type-1",
	fields: [
		{ id: "a", name: "A", options: [], kind: "text", maximum: null, retired: false },
		{ id: "b", name: "B", options: [], kind: "text", maximum: null, retired: true },
	],
});

it.live("separates archived trackers and opens a tracker", () =>
	Effect.gen(function* () {
		const view = mountHostedTestScreen(<TrackerList />, {
			query: () => Effect.succeed({ data: {} }),
			routes: { "/trackers/$trackerId": <p>Tracker page</p> },
			layer: makeApplicationsApi({
				trackers: () =>
					Effect.succeed([tracker("one", "Journal", false), tracker("two", "Old log", true)]),
			}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const archived = yield* Effect.promise(() => screen.findByRole("region", { name: "Archived" }));
		expect(within(archived).getByRole("link", { name: /^Old log/ })).toBeTruthy();
		expect(within(archived).queryByRole("link", { name: /^Journal/ })).toBeNull();
		const journal = screen.getByRole("link", { name: /^Journal/ });
		expect(journal.textContent).toContain("Subject · 1 field");
		fireEvent.click(journal);
		yield* Effect.promise(() => screen.findByText("Tracker page"));
		expect(view.router.state.location.pathname).toBe("/trackers/one");
	}),
);
