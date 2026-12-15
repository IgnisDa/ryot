import { expect } from "bun:test";

import type {
	ApplicationArrangement,
	ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fireEvent, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { testMessageCatalog } from "#/modules/i18n/provider.test-support";

import { NavigationEditorPanel } from "./editor-panel";
import { useNavigationEditor } from "./use-navigation-editor";

const destination = (
	key: string,
	name: string,
	tracker?: ApplicationDestination["tracker"],
): ApplicationDestination => ({
	key,
	name,
	slug: key,
	search: [],
	icon: "folder",
	href: `/v/p/test/garden/${key}`,
	installationId: "installation-garden",
	packageId: PluginPackageId.make("test/garden"),
	kind: tracker === undefined ? "view" : "tracker",
	...(tracker === undefined ? {} : { tracker }),
});

const tracker = (key: string, name: string) =>
	destination(key, name, { fields: true, actionHref: `/trackers/${key}/new` });

const mountEditor = (
	arrangement: typeof ApplicationArrangement.Type,
	onAddTracker: () => void = () => undefined,
) => {
	function Editor() {
		const editor = useNavigationEditor({ arrangement, active: true, refetch: () => undefined });
		return (
			<NavigationEditorPanel
				editor={editor}
				readOnly={false}
				initialSection="add"
				onAddTracker={onAddTracker}
			/>
		);
	}
	return mountHostedTestScreen(<Editor />, {
		layer: makeApplicationsApi({}),
		query: () => Effect.succeed({ data: {} }),
		catalogs: [testMessageCatalog("Fixture")],
	});
};

const arrangement = {
	revision: 3,
	canUndo: false,
	selection: null,
	active: ["seedlings"],
	applicationId: "application-1",
	catalog: [
		destination("seedlings", "Seedlings"),
		destination("harvests", "Harvests"),
		tracker("movies", "Movies"),
		destination("garden", "Garden"),
		tracker("books", "Books"),
	],
};

const addableNames = (list: HTMLElement) =>
	within(list)
		.getAllByRole("listitem")
		.map((item) => item.textContent);

it.live("offers trackers first and keeps other pages under More pages", () =>
	Effect.gen(function* () {
		const view = mountEditor(arrangement);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const heading = yield* Effect.promise(() => screen.findByRole("heading", { name: "Trackers" }));
		const [trackers] = within(heading.parentElement ?? document.body).getAllByRole("list");
		expect(addableNames(trackers)).toEqual(["Movies", "Books"]);
		expect(screen.queryByRole("button", { name: "Add Harvests" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "More pages" }));
		yield* Effect.promise(() => screen.findByRole("button", { name: "Add Harvests" }));
		expect(screen.getByRole("button", { name: "Add Garden" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Add Books" }));
		expect(screen.getByRole("button", { name: "Remove Books" })).toBeTruthy();
		expect(addableNames(trackers)).toEqual(["Movies"]);
	}),
);

it.live("lists other pages directly when every tracker is already shown", () =>
	Effect.gen(function* () {
		const view = mountEditor({ ...arrangement, active: ["movies", "books"] });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Available" }));
		expect(screen.queryByRole("button", { name: "More pages" })).toBeNull();
		expect(screen.getByRole("button", { name: "Add Harvests" })).toBeTruthy();
	}),
);

it.live("starts a new tracker and links to tracker management until there are edits", () =>
	Effect.gen(function* () {
		const added: string[] = [];
		const view = mountEditor(arrangement, () => added.push("tracker"));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const create = yield* Effect.promise(() =>
			screen.findByRole("button", { name: "New tracker" }),
		);
		fireEvent.click(create);
		expect(added).toEqual(["tracker"]);
		expect(screen.getByRole("link", { name: "Manage trackers" }).getAttribute("href")).toBe(
			"/trackers",
		);
		fireEvent.click(screen.getByRole("button", { name: "Add Books" }));
		expect(screen.queryByRole("link", { name: "Manage trackers" })).toBeNull();
	}),
);
