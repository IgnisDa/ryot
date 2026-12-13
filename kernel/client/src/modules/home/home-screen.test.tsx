import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import {
	type ApplicationArrangement,
	ApplicationConflict,
	type ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { AuthenticatedApiError, makeAuthenticatedApi } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { makeOAuthTokenServiceStub } from "#/modules/auth/token-service.test-layer";
import { testMessage, testMessageCatalog } from "#/modules/i18n/provider.test-support";
import { fakeClientStorageLayer } from "#/persistence/storage.test-layer";

import { HomeScreen } from "./home-screen";

type Arrangement = typeof ApplicationArrangement.Type;
type SummaryReply = null | "failed" | "unavailable" | { readonly name: string };

const packageId = PluginPackageId.make("test/garden");
const destination = (
	key: string,
	name: string,
	overrides: Partial<ApplicationDestination> = {},
): ApplicationDestination => ({
	key,
	name,
	packageId,
	slug: key,
	search: [],
	kind: "view",
	icon: "folder",
	summary: false,
	href: `/v/p/test/garden/${key}`,
	installationId: "installation-garden",
	...overrides,
});
const catalog = [
	destination("seedlings", "Seedlings", { summary: true }),
	destination("harvests", "Harvests", { summary: true, kind: "collection" }),
	destination("overview", "Garden", { kind: "overview", href: "/p/test/garden" }),
];
const arranged: Arrangement = {
	catalog,
	revision: 7,
	canUndo: false,
	selection: null,
	applicationId: "application-1",
	active: ["seedlings", "removed-page", "harvests", "overview"],
};
const action = {
	operationSlug: "record-reading",
	installationId: "installation-climate",
	packageId: PluginPackageId.make("test/climate"),
};
const shortcut = { action, optionId: "temperature", id: "6f1c3c1e-8a52-4d47-9d1f-4b8f6f0f6d11" };

const tokens = makeOAuthTokenServiceStub({
	accessToken: () => Effect.succeed("test.eyJzdWIiOiJ1c2VyLTEifQ.signature"),
});

const mountHome = (
	options: {
		readonly readOnly?: boolean;
		readonly summary?: (key: string, attempt: number) => SummaryReply;
		readonly arrangement?: () => Effect.Effect<Arrangement, AuthenticatedApiError>;
		readonly selected?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
	} = {},
) => {
	const selections: Array<ContractRequest<"applications", "replaceSelection">> = [];
	const summaryAttempts = new Map<string, number>();
	const http = HttpClient.make((request, url) => {
		const key = url.searchParams.get("key") ?? "";
		const attempt = (summaryAttempts.get(key) ?? 0) + 1;
		summaryAttempts.set(key, attempt);
		const reply = options.summary?.(key, attempt) ?? null;
		let response = Response.json({ item: null });
		if (reply === "failed") {
			response = new Response("unavailable", { status: 503 });
		} else if (reply === "unavailable") {
			response = Response.json(
				{ _tag: "ApplicationActionUnavailable", reason: { code: "action-unavailable" } },
				{ status: 404 },
			);
		} else if (reply !== null) {
			response = Response.json({ item: { name: reply.name, entityId: `entity-${key}` } });
		}
		return Effect.succeed(HttpClientResponse.fromWeb(request, response));
	});
	const view = mountHostedTestScreen(
		<HomeScreen compact={false} readOnly={options.readOnly === true} />,
		{
			query: () => Effect.succeed({ data: {} }),
			catalogs: [testMessageCatalog("Record a reading")],
			routes: {
				"/trackers/new": <p>New tracker editor</p>,
				"/v/p/test/garden/seedlings": <p>Seedlings page</p>,
			},
			layer: Layer.mergeAll(
				fakeClientStorageLayer(),

				makeApplicationsApi({
					arrangement: () =>
						Effect.suspend(() => options.arrangement?.() ?? Effect.succeed(arranged)),
					summary: (scope, request) =>
						makeAuthenticatedApi(tokens, http).run(scope, (client) =>
							client.applications.summary(request),
						),
					actionOptions: () =>
						Effect.succeed({
							pin: { configRevisionId: null, revisionId: "revision-1" },
							options: [{ unit: "°C", id: "temperature", name: "Room temperature" }],
						}),
					get: () =>
						Effect.succeed({
							revision: 7,
							canUndo: false,
							home: [shortcut],
							applicationId: "application-1",
							actions: [{ action, title: testMessage("Record a reading") }],
						}),
					replaceSelection: (_scope, request) =>
						Effect.suspend(() => {
							selections.push(request);
							return options.selected?.(selections.length) ?? Effect.void;
						}).pipe(
							Effect.as({ home: [], revision: 8, canUndo: true, applicationId: "application-1" }),
						),
				}),
			),
		},
	);
	return { view, selections, summaryAttempts };
};

const pageNames = () =>
	within(screen.getByRole("list", { name: "Pages" }))
		.getAllByRole("link")
		.map((link) => link.textContent);

it.live("shows arranged pages in order with their latest items", () =>
	Effect.gen(function* () {
		const home = mountHome({
			summary: (key) => (key === "seedlings" ? { name: "Tomato, cherry" } : null),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const latest = yield* Effect.promise(() =>
			screen.findByRole("link", { name: "Tomato, cherry" }),
		);
		expect(latest.getAttribute("href")).toBe("/e/entity-seedlings");
		yield* Effect.promise(() => screen.findByText("Nothing here yet"));
		expect(pageNames()).toEqual(["Seedlings", "Page unavailable", "Harvests", "Garden"]);
		expect(screen.getByRole("link", { name: /^Page unavailable/ }).getAttribute("href")).toBe(
			"/navigation?section=shown",
		);
		expect(new Set(home.summaryAttempts.keys())).toEqual(new Set(["harvests", "seedlings"]));
		expect(screen.getByRole("link", { name: "History" }).getAttribute("href")).toBe(
			"/v/k/calendar",
		);
		fireEvent.click(within(screen.getByRole("list", { name: "Pages" })).getByText("Seedlings"));
		yield* Effect.promise(() => screen.findByText("Seedlings page"));
	}),
);

it.live("lets the person create a tracker or show pages they already have", () =>
	Effect.gen(function* () {
		const home = mountHome();
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		fireEvent.click(screen.getByRole("button", { name: "Add tracker" }));
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog"));
		expect(
			within(dialog)
				.getByRole("link", { name: /^Show existing pages/ })
				.getAttribute("href"),
		).toBe("/navigation?section=add");
		fireEvent.click(within(dialog).getByRole("link", { name: /^Create a tracker/ }));
		yield* Effect.promise(() => screen.findByText("New tracker editor"));
	}),
);

it.live("leaves the fixed History page out of Home pages and the page choice", () =>
	Effect.gen(function* () {
		const calendar = destination("calendar", "Calendar", { href: "/v/k/calendar" });
		const home = mountHome({
			arrangement: () =>
				Effect.succeed({
					...arranged,
					catalog: [...catalog, calendar],
					active: ["seedlings", "calendar", "harvests"],
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		expect(pageNames()).toEqual(["Seedlings", "Harvests"]);
		fireEvent.click(screen.getByRole("button", { name: "Choose pages" }));
		const group = screen.getByRole("group", { name: "Choose pages" });
		expect(within(group).getAllByRole("checkbox")).toHaveLength(3);
		expect(within(group).queryByRole("checkbox", { name: "Calendar" })).toBeNull();
	}),
);

it.live("keeps the rest of Home usable when one summary fails", () =>
	Effect.gen(function* () {
		const home = mountHome({
			summary: (key, attempt) => {
				if (key === "harvests") {
					return { name: "First beans" };
				}
				return attempt === 1 ? "failed" : { name: "Basil" };
			},
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("Couldn't load the latest item."));
		expect(screen.getByRole("link", { name: "First beans" })).toBeTruthy();
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ })),
		);
		const sheet = yield* Effect.promise(() =>
			screen.findByRole("dialog", { name: "Record a reading" }),
		);
		fireEvent.keyDown(sheet, { key: "Escape" });
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByRole("link", { name: "Basil" }));
		expect(home.summaryAttempts.get("seedlings")).toBe(2);
	}),
);

it.live("leaves out a summary whose source is no longer available", () =>
	Effect.gen(function* () {
		const home = mountHome({
			summary: (key) => (key === "seedlings" ? "unavailable" : { name: "First beans" }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("link", { name: "First beans" }));
		const summaries = screen.getByRole("list", { name: "Latest" });
		yield* Effect.promise(() =>
			waitFor(() => expect(within(summaries).getAllByRole("listitem")).toHaveLength(1)),
		);
		expect(screen.queryByText("Couldn't load the latest item.")).toBeNull();
		expect(pageNames()).toContain("Seedlings");
	}),
);

it.live("keeps shortcuts usable while pages can't load", () =>
	Effect.gen(function* () {
		const connection = { lost: true };
		const home = mountHome({
			arrangement: () =>
				connection.lost
					? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
					: Effect.succeed(arranged),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("Couldn't load your pages."));
		expect(screen.queryByRole("list", { name: "Latest" })).toBeNull();
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ })),
		);
		const sheet = yield* Effect.promise(() =>
			screen.findByRole("dialog", { name: "Record a reading" }),
		);
		fireEvent.keyDown(sheet, { key: "Escape" });
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		connection.lost = false;
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		expect(pageNames()[0]).toBe("Seedlings");
	}),
);

it.live("offers suggested pages after the person cleared every page", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () => Effect.succeed({ ...arranged, active: [], selection: [] }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("No pages yet"));
		expect(screen.getByRole("button", { name: "Add tracker" })).toBeTruthy();
		expect(screen.getByRole("link", { name: /^Import data/ }).getAttribute("href")).toBe(
			"/settings/import-data",
		);
		fireEvent.click(screen.getByRole("button", { name: "Use suggested pages" }));
		yield* Effect.promise(() => waitFor(() => expect(home.selections).toHaveLength(1)));
		expect(home.selections[0].payload).toMatchObject({ selection: null, expectedRevision: 7 });
	}),
);

it.live("offers only new trackers when no pages are suggested", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () => Effect.succeed({ ...arranged, active: [], catalog: [] }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("No pages yet"));
		expect(screen.queryByRole("button", { name: "Use suggested pages" })).toBeNull();
		expect(screen.getByRole("button", { name: "Add tracker" })).toBeTruthy();
	}),
);

const choices = () =>
	within(screen.getByRole("group", { name: "Choose pages" })).getAllByRole("checkbox");

it.live("starts from a few chosen pages instead of the suggested ones", () =>
	Effect.gen(function* () {
		let current = arranged;
		const home = mountHome({ arrangement: () => Effect.succeed(current) });
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("Suggested from your trackers."));
		fireEvent.click(screen.getByRole("button", { name: "Choose pages" }));
		const group = screen.getByRole("group", { name: "Choose pages" });
		expect(document.activeElement).toBe(group);
		expect(choices().map((choice) => choice.getAttribute("aria-checked"))).toEqual([
			"false",
			"false",
			"false",
		]);
		expect(screen.getByRole("button", { name: "Start empty" })).toBeTruthy();
		fireEvent.click(within(group).getByRole("checkbox", { name: "Harvests" }));
		fireEvent.click(within(group).getByRole("checkbox", { name: "Seedlings" }));
		current = { ...arranged, revision: 8, selection: ["seedlings", "harvests"] };
		fireEvent.click(screen.getByRole("button", { name: "Use 2 pages" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("group")).toBeNull()));
		expect(home.selections.map((request) => request.payload)).toMatchObject([
			{ expectedRevision: 7, selection: ["seedlings", "harvests"] },
		]);
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("button", { name: "Choose pages" })).toBeNull()),
		);
		expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Pages" }));
	}),
);

it.live("keeps the suggested pages when the person changes their mind", () =>
	Effect.gen(function* () {
		const home = mountHome();
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Choose pages" })),
		);
		fireEvent.click(screen.getByRole("checkbox", { name: "Garden" }));
		fireEvent.click(screen.getByRole("button", { name: "Keep suggested" }));
		const choose = yield* Effect.promise(() =>
			screen.findByRole("button", { name: "Choose pages" }),
		);
		yield* Effect.promise(() => waitFor(() => expect(document.activeElement).toBe(choose)));
		expect(pageNames()[0]).toBe("Seedlings");
		expect(home.selections).toHaveLength(0);
		fireEvent.click(choose);
		expect(choices().some((choice) => choice.getAttribute("aria-checked") === "true")).toBe(false);
	}),
);

it.live("retries starting empty with the same submission after a failure", () =>
	Effect.gen(function* () {
		const home = mountHome({
			selected: (attempt) =>
				attempt === 1
					? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
					: Effect.void,
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Choose pages" })),
		);
		fireEvent.click(screen.getByRole("button", { name: "Start empty" }));
		yield* Effect.promise(() => screen.findByText("Couldn't update Home. Try again."));
		expect(screen.getByRole("group", { name: "Choose pages" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Start empty" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("group")).toBeNull()));
		const [first, second] = home.selections.map((request) => request.payload);
		expect(first).toMatchObject({ selection: [], expectedRevision: 7 });
		expect(second.idempotencyKey).toBe(first.idempotencyKey);
		expect(screen.queryByText("Couldn't update Home. Try again.")).toBeNull();
	}),
);

it.live("reloads pages when they changed on another device while choosing", () =>
	Effect.gen(function* () {
		let current = arranged;
		const home = mountHome({
			arrangement: () => Effect.succeed(current),
			selected: () =>
				Effect.fail(
					new AuthenticatedApiError({
						cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
					}),
				),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Choose pages" })),
		);
		fireEvent.click(screen.getByRole("checkbox", { name: "Harvests" }));
		current = { ...arranged, revision: 9, active: ["harvests"], selection: ["harvests"] };
		fireEvent.click(screen.getByRole("button", { name: "Use 1 page" }));
		yield* Effect.promise(() => screen.findByText("Home changed on another device."));
		yield* Effect.promise(() => waitFor(() => expect(pageNames()).toEqual(["Harvests"])));
		expect(screen.queryByRole("button", { name: "Choose pages" })).toBeNull();
	}),
);

it.live("shows suggested pages without letting the demo change them", () =>
	Effect.gen(function* () {
		const home = mountHome({ readOnly: true });
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const choose = yield* Effect.promise(() =>
			screen.findByRole("button", { name: "Choose pages" }),
		);
		expect(choose.hasAttribute("disabled")).toBe(true);
	}),
);

it.live("offers no choice once the person arranged their own pages", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () => Effect.succeed({ ...arranged, selection: ["seedlings", "harvests"] }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		expect(screen.queryByRole("button", { name: "Choose pages" })).toBeNull();
		expect(screen.queryByText("Suggested from your trackers.")).toBeNull();
	}),
);
