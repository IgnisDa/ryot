import { expect } from "bun:test";

import type {
	AppChange,
	AppDirectory,
	AppProfile,
} from "@ryot-io/contract/modules/applications/profiles";
import type { SavedQuestion } from "@ryot-io/contract/modules/applications/questions";
import {
	ApplicationConflict,
	type ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { ApplicationsManager } from "./manager";
import type { ChangeApp } from "./manager-change";

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const app = (overrides: Partial<AppProfile> & Pick<AppProfile, "id" | "name">): AppProfile => ({
	rule: null,
	revision: 1,
	start: "home",
	readOnly: false,
	theme: "inherit",
	isDefault: false,
	...overrides,
});

const personal = app({ id: "default", isDefault: true, name: "Personal" });
const kitchen = app({ revision: 4, id: "kitchen", name: "Kitchen", start: "photos" });
const directory: AppDirectory = { apps: [personal, kitchen] };

const evenings: SavedQuestion = {
	id: "q1",
	name: "Evenings",
	question: { group: "month", source: "meals" },
};

const meals: ApplicationDestination = {
	search: [],
	icon: "list",
	slug: "meals",
	name: "Meals",
	summary: false,
	key: "t:meals",
	kind: "tracker",
	packageId: null,
	installationId: null,
	href: "/trackers/meals",
	tracker: { fields: true, actionHref: "/trackers/meals?record=1" },
};

const stale = () =>
	new AuthenticatedApiError({
		cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
	});

const mount = (
	options: {
		readonly demo?: boolean;
		readonly change?: ChangeApp;
		readonly directory?: AppDirectory;
		readonly currentId?: null | string;
		readonly trackers?: readonly ApplicationDestination[];
	} = {},
) => {
	const changes: AppChange[] = [];
	const reloads: string[] = [];
	const change: ChangeApp = (input) => {
		changes.push(input);
		return options.change?.(input) ?? Effect.succeed({ id: input.id });
	};
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<ApplicationsManager
				change={change}
				questions={[evenings]}
				demo={options.demo ?? false}
				trackers={options.trackers ?? []}
				reload={() => reloads.push("reload")}
				directory={options.directory ?? directory}
				currentId={options.currentId === undefined ? null : options.currentId}
				hrefOf={(profile) => (profile.isDefault ? "/home" : `/home?app=${profile.id}`)}
			/>
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: makeApplicationsApi({ trackers: () => Effect.succeed([]) }),
		},
	);
	return Effect.acquireRelease(Effect.succeed({ changes, reloads }), () =>
		Effect.promise(view.dispose),
	);
};

const find = (role: string, name: RegExp | string) =>
	Effect.promise(() => screen.findByRole(role, { name }));

const choose = (name: string) =>
	Effect.gen(function* () {
		const option = yield* find("option", name);
		fireEvent.pointerDown(option, { pointerType: "mouse" });
		fireEvent.click(option);
	});

it.live("lists apps with plain launch links except for the one in use", () =>
	Effect.gen(function* () {
		yield* mount({ directory: { apps: [personal, { ...kitchen, readOnly: true }] } });
		expect(
			yield* Effect.promise(() => screen.findByText("Default · In use · Opens on Home")),
		).toBeTruthy();
		expect(screen.getByText("Opens on Photos")).toBeTruthy();
		expect(screen.getByText("Read-only")).toBeTruthy();
		expect(screen.queryByRole("link", { name: "Open Personal" })).toBeNull();
		expect(screen.getByRole("link", { name: "Open Kitchen" }).getAttribute("href")).toBe(
			"/home?app=kitchen",
		);
	}),
);

it.live("saves settings and a saved question as the rule with the app's revision", () =>
	Effect.gen(function* () {
		const { changes } = yield* mount();
		fireEvent.click(yield* find("button", "Edit Kitchen"));
		const dialog = within(yield* find("dialog", "Edit app"));
		fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), {
			target: { value: " Pantry " },
		});
		fireEvent.click(dialog.getByRole("switch", { name: "Read-only" }));
		fireEvent.click(dialog.getByRole("combobox", { name: /^Rule/ }));
		yield* choose("Evenings");
		expect(
			dialog
				.getByRole("textbox", { name: "Link" })
				.getAttribute("value")
				?.endsWith("/home?app=kitchen"),
		).toBe(true);
		fireEvent.click(dialog.getByRole("button", { name: "Save" }));
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit app" })).toBeNull()),
		);
		expect(changes).toEqual([
			{
				revision: 4,
				id: "kitchen",
				kind: "update",
				settings: {
					name: "Pantry",
					readOnly: true,
					start: "photos",
					theme: "inherit",
					rule: { name: "Evenings", question: evenings.question },
				},
			},
		]);
	}),
);

it.live("keeps the default app writable and undeletable", () =>
	Effect.gen(function* () {
		yield* mount();
		fireEvent.click(yield* find("button", "Edit Personal"));
		const dialog = within(yield* find("dialog", "Edit app"));
		expect(dialog.getByRole("switch", { name: "Read-only" }).hasAttribute("disabled")).toBe(true);
		expect(dialog.getByText("The default app can always change records.")).toBeTruthy();
		expect(dialog.queryByRole("button", { name: "Delete app" })).toBeNull();
	}),
);

it.live("offers the latest version after a conflicting save", () =>
	Effect.gen(function* () {
		const { reloads } = yield* mount({ change: () => Effect.fail(stale()) });
		fireEvent.click(yield* find("button", "Edit Kitchen"));
		const dialog = within(yield* find("dialog", "Edit app"));
		const name = dialog.getByRole("textbox", { name: "Name" });
		fireEvent.change(name, { target: { value: "Pantry" } });
		fireEvent.click(dialog.getByRole("button", { name: "Save" }));
		expect(
			yield* Effect.promise(() => dialog.findByText("This app changed somewhere else.")),
		).toBeTruthy();
		fireEvent.click(dialog.getByRole("button", { name: "Use latest" }));
		expect(reloads).toEqual(["reload"]);
		expect(name).toHaveProperty("value", "Kitchen");
		expect(dialog.queryByText("This app changed somewhere else.")).toBeNull();
	}),
);

it.live("deletes an app after confirmation", () =>
	Effect.gen(function* () {
		const { changes } = yield* mount();
		fireEvent.click(yield* find("button", "Edit Kitchen"));
		fireEvent.click(yield* find("button", "Delete app"));
		const confirm = within(yield* find("alertdialog", "Delete Kitchen?"));
		expect(confirm.getByText("Your records stay in Personal.")).toBeTruthy();
		fireEvent.click(confirm.getByRole("button", { name: "Delete" }));
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit app" })).toBeNull()),
		);
		expect(changes).toEqual([{ revision: 4, id: "kitchen", kind: "remove" }]);
	}),
);

it.live("explains that app links are not a way to share", () =>
	Effect.gen(function* () {
		yield* mount();
		expect(
			yield* Effect.promise(() =>
				screen.findByText(
					"App links open your own account. To give someone a tracker, share it as a file.",
				),
			),
		).toBeTruthy();
		expect(screen.getByRole("button", { name: "Import tracker" })).toBeTruthy();
	}),
);

it.live("keeps the tracker and its history when deleting an app added from a file", () =>
	Effect.gen(function* () {
		yield* mount({ directory: { apps: [personal, { ...kitchen, templateSource: "visits" }] } });
		fireEvent.click(yield* find("button", "Edit Kitchen"));
		fireEvent.click(yield* find("button", "Delete app"));
		const confirm = within(yield* find("alertdialog", "Delete Kitchen?"));
		expect(
			confirm.getByText(
				"Your records stay in Personal. The tracker and its history stay too, and you can still export your entries.",
			),
		).toBeTruthy();
	}),
);

it.live("creates an app from a tracker and shows its link", () =>
	Effect.gen(function* () {
		const created = app({ id: "new-app", name: "Meal log" });
		const { changes } = yield* mount({
			trackers: [meals],
			change: () => Effect.succeed({ id: created.id }),
		});
		fireEvent.click(yield* find("button", "New app"));
		const dialog = within(yield* find("dialog", "New app"));
		fireEvent.click(dialog.getByRole("radio", { name: "A tracker" }));
		expect(dialog.getByRole("combobox", { name: /^Tracker: Meals/ })).toBeTruthy();
		fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), {
			target: { value: "Meal log" },
		});
		fireEvent.click(dialog.getByRole("button", { name: "Create app" }));
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("dialog", { name: "New app" })).toBeNull()),
		);
		expect(changes).toHaveLength(1);
		expect(changes[0]).toMatchObject({
			kind: "create",
			copyFrom: null,
			tracker: "t:meals",
			settings: { rule: null, start: "home", readOnly: false, theme: "inherit", name: "Meal log" },
		});
	}),
);

it.live("starts empty or copies another app, offering trackers only when there are any", () =>
	Effect.gen(function* () {
		const { changes } = yield* mount();
		fireEvent.click(yield* find("button", "New app"));
		const dialog = within(yield* find("dialog", "New app"));
		expect(dialog.queryByRole("radio", { name: "A tracker" })).toBeNull();
		expect(dialog.getByText("Open it and ask Ryo on Home to set it up.")).toBeTruthy();
		fireEvent.click(dialog.getByRole("radio", { name: "Another app" }));
		fireEvent.click(dialog.getByRole("combobox", { name: /^App to copy/ }));
		yield* choose("Kitchen");
		fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), {
			target: { value: "Pantry" },
		});
		fireEvent.click(dialog.getByRole("button", { name: "Create app" }));
		yield* Effect.promise(() => waitFor(() => expect(changes).toHaveLength(1)));
		expect(changes[0]).toMatchObject({ tracker: null, kind: "create", copyFrom: "kitchen" });
	}),
);

it.live("sends managers to the default app from a read-only app", () =>
	Effect.gen(function* () {
		yield* mount({
			currentId: "kitchen",
			directory: { apps: [personal, { ...kitchen, readOnly: true }] },
		});
		expect(
			yield* Effect.promise(() =>
				screen.findByText("This app is read-only. Manage apps from Personal."),
			),
		).toBeTruthy();
		expect(screen.getAllByRole("link", { name: "Open Personal" })[0]?.getAttribute("href")).toBe(
			"/home",
		);
		expect(screen.queryByRole("button", { name: "New app" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Edit Kitchen" }));
		const dialog = within(yield* find("dialog", "Edit app"));
		expect(dialog.getByRole("textbox", { name: "Name" }).hasAttribute("disabled")).toBe(true);
		expect(dialog.queryByRole("button", { name: "Save" })).toBeNull();
	}),
);

it.live("keeps the demo read-only", () =>
	Effect.gen(function* () {
		yield* mount({ demo: true });
		yield* find("button", "Edit Kitchen");
		expect(screen.queryByRole("button", { name: "New app" })).toBeNull();
	}),
);
