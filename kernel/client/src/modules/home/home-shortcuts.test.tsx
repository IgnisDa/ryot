import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import type {
	ApplicationArrangement,
	ApplicationDestination,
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

import { HomeShortcuts } from "./home-shortcuts";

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
		readonly summary?: (key: string, attempt: number) => SummaryReply;
		readonly arrangement?: () => Effect.Effect<Arrangement, AuthenticatedApiError>;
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
	const view = mountHostedTestScreen(<HomeShortcuts compact={false} readOnly={false} />, {
		query: () => Effect.succeed({ data: {} }),
		catalogs: [testMessageCatalog("Record a reading")],
		routes: { "/v/p/test/garden/seedlings": <p>Seedlings page</p> },
		layer: Layer.mergeAll(
			fakeClientStorageLayer(),

			makeApplicationsApi({
				summary: (scope, request) =>
					makeAuthenticatedApi(tokens, http).run(scope, (client) =>
						client.applications.summary(request),
					),
				arrangement: () =>
					Effect.suspend(() => options.arrangement?.() ?? Effect.succeed(arranged)),
				replaceSelection: (_scope, request) =>
					Effect.sync(() => {
						selections.push(request);
						return { home: [], revision: 8, canUndo: true, applicationId: "application-1" };
					}),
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
			}),
		),
	});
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
		expect(pageNames()).toEqual([
			"Seedlings",
			"Page unavailable",
			"Harvests",
			"Garden",
			"Add tracker",
		]);
		expect(screen.getByRole("link", { name: "Add tracker" }).getAttribute("href")).toBe(
			"/navigation?section=add",
		);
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
		expect(screen.getByRole("link", { name: "Add tracker" }).getAttribute("href")).toBe(
			"/navigation?section=add",
		);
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
		expect(screen.getByRole("link", { name: "Add tracker" })).toBeTruthy();
	}),
);
