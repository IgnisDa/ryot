import { expect } from "bun:test";

import { ChangesConflict, OperationRejected, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { createTestBackgroundSubmissions } from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { anyOf, objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import {
	decodeFlatSummary,
	fixtureSummaryRecipe,
} from "../../tests/client/flat-media/summary-fixture";
import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { MediaUserDataControl } from "./user-data";

const submittedAt = "2026-10-27T09:00:00.000Z";

const entity = {
	id: "target-1",
	name: "Target Film",
	entitySchemaSlug: "movie",
	entitySchemaPluginId: "media-owner",
};

const summary = (schemaSlug = "movie", isInMediaLibrary = true) =>
	decodeFlatSummary(fixtureSummaryRecipe, {
		schemaSlug,
		id: "media-1",
		isInMediaLibrary,
		name: "Source Film",
	});

const openMenu = (container: HTMLElement) =>
	clickRyotElement(getByRole(container, "button", { name: "More actions" }));

const chooseMenuItem = (container: HTMLElement, name: string) => {
	openMenu(container);
	return waitFor(() => getByRole(document.body, "menuitem", { name }));
};

const chooseRemove = (container: HTMLElement) => chooseMenuItem(container, "Delete your data…");

const entityQuery = () =>
	Effect.succeed({
		data: {
			destination: {
				type: "rows",
				pageInfo: { limit: 1, hasMore: false, nextCursor: null },
				items: [
					{
						id: entity.id,
						name: entity.name,
						entitySchemaSlug: entity.entitySchemaSlug,
						entitySchemaPluginId: entity.entitySchemaPluginId,
					},
				],
			},
		},
	});

it.live(
	"offers removal without library membership and lets the user cancel",
	() =>
		Effect.gen(function* () {
			const calls: unknown[] = [];
			const mounted = mountRyotClient(
				{
					invokeOperation: (request) =>
						Effect.sync(() => {
							calls.push(request);
							return { value: {}, committed: { events: [] } };
						}),
				},
				<MediaUserDataControl media={summary("movie", false)} />,
			);
			try {
				clickRyotElement(yield* Effect.promise(() => chooseRemove(mounted.container)));
				expect(getByRole(document.body, "alertdialog").textContent).toContain("Source Film");
				expect(getByRole(document.body, "alertdialog").textContent).toContain(
					"permanently deletes",
				);
				expect(getByRole(document.body, "alertdialog").textContent).toContain(
					"Title details aren't affected",
				);
				clickRyotElement(getByRole(document.body, "button", { name: "Cancel" }));
				expect(queryByRole(document.body, "alertdialog")).toBeNull();
				expect(calls).toEqual([]);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

it.live.each([
	{
		kind: "movie",
		action: "remove",
		view: "all-movies",
		confirm: "Delete data",
		menu: "Delete your data…",
		label: "user-data.deleted",
	},
	{
		kind: "show",
		action: "delete",
		view: "all-shows",
		menu: "Delete title…",
		label: "title.deleted",
		confirm: "Delete title",
	},
])(
	"goes back to the list once $menu is confirmed",
	({ kind, menu, view, label, action, confirm }) =>
		Effect.gen(function* () {
			const navigation: unknown[] = [];
			const background = createTestBackgroundSubmissions();
			const mounted = mountRyotClient(
				{ ...background.adapter, navigate: (mode, target) => navigation.push({ mode, target }) },
				<MediaUserDataControl media={{ ...summary(kind), isCustom: true }} />,
			);
			try {
				clickRyotElement(yield* Effect.promise(() => chooseMenuItem(mounted.container, menu)));
				clickRyotElement(getByRole(document.body, "button", { name: confirm }));
				yield* Effect.promise(() => waitFor(() => expect(background.requests).toHaveLength(1)));
				expect(background.requests[0]).toMatchObject({
					slug: "media-user-data",
					label: { key: label, params: { name: "Source Film" } },
					input: { action, entityId: "media-1", entitySchemaSlug: kind },
				});
				yield* Effect.promise(() => waitFor(() => expect(navigation).toHaveLength(1)));
				expect(navigation).toEqual([
					{
						mode: "replace",
						target: {
							kind: "saved-view",
							reference: { slug: view, kind: "plugin", pluginId: "media-owner" },
						},
					},
				]);
				expect(queryByRole(document.body, "alertdialog")).toBeNull();
			} finally {
				mounted.unmount();
			}
		}),
);

it.live("offers to delete a title only to the person who created it", () =>
	Effect.gen(function* () {
		const mounted = mountRyotClient(
			{},
			<MediaUserDataControl media={{ ...summary(), isCustom: false }} />,
		);
		try {
			yield* Effect.promise(() => chooseMenuItem(mounted.container, "Delete your data…"));
			expect(queryByRole(document.body, "menuitem", { name: "Delete title…" })).toBeNull();
		} finally {
			mounted.unmount();
		}
	}),
);

it.live("searches the web for the title", () =>
	Effect.gen(function* () {
		const opened: string[] = [];
		const mounted = mountRyotClient(
			{ openExternalLink: ({ url }) => Effect.sync(() => void opened.push(url)) },
			<MediaUserDataControl media={summary()} />,
		);
		try {
			clickRyotElement(
				yield* Effect.promise(() => chooseMenuItem(mounted.container, "Search the web")),
			);
			yield* Effect.promise(() =>
				waitFor(() => expect(opened).toEqual(["https://www.google.com/search?q=Source%20Film"])),
			);
		} finally {
			mounted.unmount();
		}
	}),
);

it.live(
	"picks a same-schema owned destination, names both items, then replaces to the target",
	() =>
		Effect.gen(function* () {
			const picks: unknown[] = [];
			const operations: unknown[] = [];
			const navigation: unknown[] = [];
			const mounted = mountRyotClient(
				{
					query: () => entityQuery(),
					navigate: (mode, target) => navigation.push({ mode, target }),
					pickEntity: (request) =>
						Effect.sync(() => {
							picks.push(request);
							return { kind: "selected", entityIds: ["target-1"] };
						}),
					invokeOperation: (request) =>
						Effect.sync(() => {
							operations.push(request);
							return { value: {}, committed: { events: [] } };
						}),
				},
				<MediaUserDataControl media={summary()} />,
			);
			try {
				yield* Effect.promise(() => mounted.setTime(Date.parse(submittedAt)));
				clickRyotElement(
					yield* Effect.promise(() => chooseMenuItem(mounted.container, "Merge your data into…")),
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(getByRole(document.body, "alertdialog").textContent).toContain("Target Film"),
					),
				);
				expect(picks).toEqual([
					{
						schema: { slug: "movie", owner: { kind: "plugin", pluginId: "media-owner" } },
						own: {
							excluding: ["media-1"],
							title: {
								namespace: "media-owner",
								key: "user-data.merge-into",
								params: { name: "Source Film" },
							},
						},
					},
				]);
				const detail = getByRole(document.body, "alertdialog").textContent;
				expect(detail).toContain("Source Film");
				expect(detail).toContain("Target Film");
				expect(detail).toContain("history");
				expect(detail).toContain("reviews");
				expect(detail).toContain("owned copies");
				expect(detail).toContain("monitoring");
				expect(detail).toContain("collections");
				expect(detail).toContain("Title details aren't affected");
				expect(detail).toContain("Connected apps may add data back");
				clickRyotElement(getByRole(document.body, "button", { name: "Merge data" }));
				yield* Effect.promise(() => waitFor(() => expect(operations).toHaveLength(1)));
				yield* Effect.promise(() => waitFor(() => expect(navigation).toHaveLength(1)));
				expect(operations[0]).toEqual<unknown>(
					objectContaining({
						slug: "media-user-data",
						idempotencyKey: anyOf(String),
						input: objectContaining({
							submittedAt,
							action: "merge",
							mergeFrom: "media-1",
							mergeInto: "target-1",
							entitySchemaSlug: "movie",
						}),
					}),
				);
				expect(navigation).toEqual([
					{ mode: "replace", target: { kind: "entity", entityId: "target-1" } },
				]);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

it.live.each([
	{ entityIds: ["media-1"], message: "Choose a different title to merge into." },
	{ entityIds: ["target-1", "target-2"], message: "Choose one title to merge into." },
	{ entityIds: [], message: "Choose one title to merge into." },
])(
	"rejects an invalid destination selection: $message",
	({ message, entityIds }) =>
		Effect.gen(function* () {
			const operations: unknown[] = [];
			const mounted = mountRyotClient(
				{
					pickEntity: () => Effect.succeed({ entityIds, kind: "selected" }),
					invokeOperation: (request) =>
						Effect.sync(() => {
							operations.push(request);
							return { value: {}, committed: { events: [] } };
						}),
				},
				<MediaUserDataControl media={summary()} />,
			);
			try {
				clickRyotElement(
					yield* Effect.promise(() => chooseMenuItem(mounted.container, "Merge your data into…")),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(getByRole(mounted.container, "alert").textContent).toBe(message)),
				);
				expect(queryByRole(document.body, "alertdialog")).toBeNull();
				expect(operations).toEqual([]);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

const conflictError = (conflict: ChangesConflict["conflict"]) => new ChangesConflict({ conflict });

for (const [failure, error, message] of [
	[
		"a state-conflict conflict",
		conflictError("state-conflict"),
		"Your data changed. Refresh this page and try again.",
	],
	[
		"a child-mapping-conflict conflict",
		conflictError("child-mapping-conflict"),
		"Some episodes or seasons don't match. Refresh both titles and try again.",
	],
	[
		"an entity-not-found conflict",
		conflictError("entity-not-found"),
		"One of these titles no longer exists. Refresh and try again.",
	],
	["an entity-stale conflict", conflictError("entity-stale"), "Couldn't finish this change."],
	[
		"a refusal with its reason",
		new OperationRejected({
			rejection: { namespace: "kernel", key: "error.entity-user-data.identity-mismatch" },
		}),
		"These items don't match. Choose a destination with the same identity.",
	],
	[
		"a definite failure without asking for a retry",
		new RyotClientError({ reason: "operation-failed" }),
		"Couldn't finish this change.",
	],
] as const) {
	it.live(
		`keeps the confirmation open and explains ${failure} while merging`,
		() =>
			Effect.gen(function* () {
				const mounted = mountRyotClient(
					{
						query: () => entityQuery(),
						invokeOperation: () => Effect.fail(error),
						pickEntity: () => Effect.succeed({ kind: "selected", entityIds: ["target-1"] }),
					},
					<MediaUserDataControl media={summary()} />,
				);
				try {
					clickRyotElement(
						yield* Effect.promise(() => chooseMenuItem(mounted.container, "Merge your data into…")),
					);
					yield* Effect.promise(() =>
						waitFor(() => expect(queryByRole(document.body, "alertdialog")).not.toBeNull()),
					);
					clickRyotElement(getByRole(document.body, "button", { name: "Merge data" }));
					yield* Effect.promise(() =>
						waitFor(() => expect(getByRole(document.body, "alert").textContent).toBe(message)),
					);
					expect(queryByRole(document.body, "alertdialog")).not.toBeNull();
					expect(getByRole(document.body, "button", { name: "Merge data" })).toBeTruthy();
				} finally {
					mounted.unmount();
				}
			}),
		testTimeout,
	);
}

it.live(
	"retries the same immutable operation after a transport failure",
	() =>
		Effect.gen(function* () {
			const requests: unknown[] = [];
			const mounted = mountRyotClient(
				{
					navigate: () => undefined,
					query: () => entityQuery(),
					pickEntity: () => Effect.succeed({ kind: "selected", entityIds: ["target-1"] }),
					invokeOperation: (request) =>
						Effect.suspend(() => {
							requests.push(request);
							return requests.length === 1
								? Effect.fail(new RyotClientError({ reason: "transport" }))
								: Effect.succeed({ value: {}, committed: { events: [] } });
						}),
				},
				<MediaUserDataControl media={summary()} />,
			);
			try {
				clickRyotElement(
					yield* Effect.promise(() => chooseMenuItem(mounted.container, "Merge your data into…")),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(queryByRole(document.body, "alertdialog")).not.toBeNull()),
				);
				clickRyotElement(getByRole(document.body, "button", { name: "Merge data" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(getByRole(document.body, "alert").textContent).toBe(
							"Couldn't connect. Try again.",
						),
					),
				);
				clickRyotElement(getByRole(document.body, "button", { name: "Try again" }));
				yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(2)));
				expect(requests[1]).toEqual(requests[0]);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);
