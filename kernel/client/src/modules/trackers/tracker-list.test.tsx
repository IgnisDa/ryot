import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import {
	type ApplicationArrangement,
	ApplicationConflict,
	type ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { TrackerList } from "./tracker-list";

type Arrangement = typeof ApplicationArrangement.Type;

const packageId = PluginPackageId.make("test/media");

const shipped = (key: string, name: string, fields: boolean): ApplicationDestination => ({
	key,
	name,
	packageId,
	slug: key,
	search: [],
	kind: "view",
	icon: "film",
	summary: false,
	href: `/v/p/test/media/${key}`,
	installationId: "installation-media",
	tracker: { fields, actionHref: `/p/test/media/${key}/log` },
});

const personal = (id: string, name: string): ApplicationDestination => ({
	name,
	slug: id,
	search: [],
	icon: "list",
	summary: false,
	key: `t:${id}`,
	kind: "tracker",
	packageId: null,
	installationId: null,
	href: `/trackers/${id}`,
	tracker: { fields: true, actionHref: `/trackers/${id}?record=1` },
});

const archivedTracker: TrackerDefinition = {
	id: "old",
	fields: [],
	revision: 1,
	retired: true,
	name: "Old log",
	entryName: "Note",
	hintFieldId: null,
	itemName: "Subject",
	itemTypeId: "type-1",
};

const initial: Arrangement = {
	revision: 4,
	canUndo: false,
	selection: null,
	pinnedActions: [],
	applicationId: "application-1",
	active: ["t:dining", "c:notes", "movies"],
	catalog: [
		shipped("movies", "Movies", true),
		shipped("books", "Books", false),
		personal("dining", "Dining diary"),
		{
			search: [],
			name: "Notes",
			slug: "notes",
			icon: "folder",
			summary: false,
			key: "c:notes",
			packageId: null,
			href: "/e/notes",
			kind: "collection",
			installationId: null,
		},
	],
};

const routes = Object.fromEntries(
	[
		"/trackers/$trackerId",
		"/trackers/$trackerId/edit",
		"/tracker-fields",
		"/v/p/test/media/$slug",
		"/p/test/media/$slug/log",
	].map((path) => [path, <p key={path}>{path}</p>]),
);

const mountList = (
	options: { readonly readOnly?: boolean; readonly pinFailure?: AuthenticatedApiError } = {},
) => {
	let arrangement = initial;
	const selected: ContractRequest<"applications", "replaceSelection">[] = [];
	const pinned: ContractRequest<"applications", "pinAction">[] = [];
	const state = () => ({
		home: [],
		canUndo: false,
		revision: arrangement.revision,
		applicationId: arrangement.applicationId,
	});
	const view = mountHostedTestScreen(<TrackerList readOnly={options.readOnly ?? false} />, {
		routes,
		query: () => Effect.succeed({ data: {} }),
		layer: makeApplicationsApi({
			trackers: () => Effect.succeed([archivedTracker]),
			arrangement: () => Effect.sync(() => arrangement),
			replaceSelection: (_, request) =>
				Effect.sync(() => {
					selected.push(request);
					arrangement = {
						...arrangement,
						revision: arrangement.revision + 1,
						selection: request.payload.selection,
						active: request.payload.selection ?? arrangement.active,
					};
					return state();
				}),
			pinAction: (_, request) => {
				pinned.push(request);
				if (options.pinFailure !== undefined) {
					return Effect.fail(options.pinFailure);
				}
				return Effect.sync(() => {
					const keys = arrangement.pinnedActions ?? [];
					arrangement = {
						...arrangement,
						revision: arrangement.revision + 1,
						pinnedActions: request.payload.pinned
							? [...keys, request.payload.key]
							: keys.filter((key) => key !== request.payload.key),
					};
					return state();
				});
			},
		}),
	});
	return { view, pinned, selected };
};

const openMenu = (name: string) =>
	Effect.gen(function* () {
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: `Options for ${name}` })),
		);
	});

const chooseMenuItem = (name: string) =>
	Effect.gen(function* () {
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("menuitem", { name })));
	});

it.live("lists shown trackers in order and keeps hidden and archived trackers reachable", () =>
	Effect.gen(function* () {
		const list = mountList();
		yield* Effect.addFinalizer(() => Effect.promise(list.view.dispose));
		const shown = yield* Effect.promise(() =>
			screen.findByRole("region", { name: "Shown trackers" }),
		);
		expect(
			within(shown)
				.getAllByRole("listitem")
				.map((row) => row.textContent),
		).toEqual(["Dining diaryRecord", "MoviesRecord"]);
		const hidden = screen.getByRole("region", { name: "Hidden" });
		expect(within(hidden).getByText("Books")).toBeTruthy();
		const archived = screen.getByRole("region", { name: "Archived" });
		expect(within(archived).getByRole("link", { name: /Old log/ })).toBeTruthy();

		fireEvent.change(screen.getByRole("searchbox", { name: "Search trackers" }), {
			target: { value: "MOV" },
		});
		expect(within(shown).getAllByRole("listitem")).toHaveLength(1);
		expect(screen.queryByRole("region", { name: "Hidden" })).toBeNull();
		expect(screen.queryByRole("region", { name: "Archived" })).toBeNull();
		fireEvent.change(screen.getByRole("searchbox", { name: "Search trackers" }), {
			target: { value: "nothing" },
		});
		expect(screen.getByText("No matching trackers")).toBeTruthy();
		fireEvent.change(screen.getByRole("searchbox", { name: "Search trackers" }), {
			target: { value: "" },
		});

		fireEvent.click(screen.getByRole("link", { name: "Record in Movies" }));
		yield* Effect.promise(() => screen.findByText("/p/test/media/$slug/log"));
		expect(list.view.router.state.location.pathname).toBe("/p/test/media/movies/log");
	}),
);

it.live("hides and shows trackers without touching other pages", () =>
	Effect.gen(function* () {
		const list = mountList();
		yield* Effect.addFinalizer(() => Effect.promise(list.view.dispose));
		yield* openMenu("Dining diary");
		yield* chooseMenuItem("Hide");
		const hidden = yield* Effect.promise(() => screen.findByRole("region", { name: "Hidden" }));
		yield* Effect.promise(() => waitFor(() => within(hidden).getByText("Dining diary")));
		fireEvent.click(within(hidden).getByRole("button", { name: "Show Books" }));
		yield* Effect.promise(() =>
			waitFor(() => expect(within(hidden).queryByText("Books")).toBeNull()),
		);
		expect(
			list.selected.map(({ payload }) => [payload.expectedRevision, payload.selection]),
		).toEqual([
			[4, ["c:notes", "movies"]],
			[5, ["c:notes", "movies", "books"]],
		]);
	}),
);

it.live("pins and removes a tracker's action from Home", () =>
	Effect.gen(function* () {
		const list = mountList();
		yield* Effect.addFinalizer(() => Effect.promise(list.view.dispose));
		yield* openMenu("Movies");
		yield* chooseMenuItem("Pin to Home");
		const shown = screen.getByRole("region", { name: "Shown trackers" });
		yield* Effect.promise(() => within(shown).findByText("On Home"));
		yield* openMenu("Movies");
		yield* chooseMenuItem("Remove from Home");
		yield* Effect.promise(() =>
			waitFor(() => expect(within(shown).queryByText("On Home")).toBeNull()),
		);
		expect(list.pinned.map(({ payload }) => [payload.key, payload.pinned])).toEqual([
			["movies", true],
			["movies", false],
		]);
	}),
);

it.live("reports a stale arrangement instead of overwriting it", () =>
	Effect.gen(function* () {
		const list = mountList({
			pinFailure: new AuthenticatedApiError({
				cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
			}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(list.view.dispose));
		yield* openMenu("Movies");
		yield* chooseMenuItem("Pin to Home");
		yield* Effect.promise(() => screen.findByText("Your trackers changed on another device."));
		expect(screen.queryByText("On Home")).toBeNull();
	}),
);

it.live("keeps a read-only session from changing trackers", () =>
	Effect.gen(function* () {
		const list = mountList({ readOnly: true });
		yield* Effect.addFinalizer(() => Effect.promise(list.view.dispose));
		const show = yield* Effect.promise(() => screen.findByRole("button", { name: "Show Books" }));
		expect(show.hasAttribute("disabled")).toBe(true);
		yield* openMenu("Movies");
		const pin = yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Pin to Home" }));
		expect(pin.getAttribute("aria-disabled")).toBe("true");
	}),
);

it.live("edits personal trackers in the editor and shipped fields separately", () =>
	Effect.gen(function* () {
		const list = mountList();
		yield* Effect.addFinalizer(() => Effect.promise(list.view.dispose));
		yield* openMenu("Dining diary");
		yield* chooseMenuItem("Edit");
		yield* Effect.promise(() => screen.findByText("/trackers/$trackerId/edit"));
		expect(list.view.router.state.location.pathname).toBe("/trackers/dining/edit");
		yield* Effect.promise(() => list.view.router.navigate({ to: "/" }));
		yield* openMenu("Movies");
		yield* chooseMenuItem("Edit");
		yield* Effect.promise(() => screen.findByText("/tracker-fields"));
		expect(list.view.router.state.location.search).toEqual({ key: "movies" });
	}),
);
