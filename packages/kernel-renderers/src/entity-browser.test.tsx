import { afterEach, describe, expect } from "bun:test";
import { strict as assert } from "node:assert";

import type { LibraryBulkAction } from "@ryot-io/contract/modules/entity-providers/schemas";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	defineEntityPresentation,
	type EntityPresentationRegistration,
} from "@ryot-io/plugin-client-sdk/plugin";
import type { mountPluginPage } from "@ryot-io/plugin-client-sdk/testing";
import {
	createTestRyotClock,
	disposePluginBridges,
	routeLocation,
	savedViewPageContext,
	waitForMessagePortMacrotask,
} from "@ryot-io/plugin-client-sdk/testing";
import { objectContaining } from "@ryot-io/testing/matchers";
import { chooseMenuItem } from "@ryot-io/testing/menus";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Result, Schema } from "effect";

import CollectionBrowserPage from "./collection-browser";
import EntityBrowserPage from "./entity-browser";
import { browserPage, browserRow, browserSettings, mountBrowsingPage } from "./fixtures/saved-view";

let views = 0;
const clocks: Array<ReturnType<typeof createTestRyotClock>> = [];

const openBrowser = (
	options: {
		readonly search?: string;
		readonly direct?: boolean;
		readonly savedViewId?: string;
		readonly settings?: Record<string, JsonValue>;
		readonly bulkActions?: readonly LibraryBulkAction[];
		readonly clock?: ReturnType<typeof createTestRyotClock>;
		readonly entityPresentations?: readonly EntityPresentationRegistration[];
	} = {},
) => {
	views += 1;
	const context = savedViewPageContext({
		rendererName: "entity-browser",
		settings: options.settings ?? browserSettings,
		savedViewId: options.savedViewId ?? `view-${views}`,
		view: {
			icon: "book",
			name: "All Items",
			...(options.direct
				? { createRoute: { path: "/items/item-1", packageId: PluginPackageId.make("test/target") } }
				: {
						library: {
							entryActions: [],
							librarySchemaSlug: "fixture-library",
							relationshipSlug: "in-fixture-library",
							...(options.bulkActions === undefined ? {} : { bulkActions: options.bulkActions }),
						},
					}),
		},
	});
	return mountBrowsingPage(EntityBrowserPage, {
		bootstrap: options.clock?.bootstrap,
		entityPresentations: options.entityPresentations,
		location: routeLocation("/v/all-items", options.search ?? ""),
		page: {
			...context,
			contributors:
				options.bulkActions === undefined
					? []
					: [
							{
								kind: "plugin",
								contentHash: "source",
								revisionId: "revision",
								installationId: "installation",
								pluginId: PluginId.make("fixture"),
								packageId: PluginPackageId.make("test/fixture"),
							},
						],
		},
	});
};

const openCollectionBrowser = () => {
	views += 1;
	return mountBrowsingPage(CollectionBrowserPage, {
		location: routeLocation("/v/collections"),
		page: savedViewPageContext({
			rendererName: "collection-browser",
			savedViewId: `collection-view-${views}`,
			view: { icon: "library", name: "All Collections" },
			settings: {
				...browserSettings,
				tableColumns: [
					...browserSettings.tableColumns,
					{ label: "Items", field: "memberCount", displayKind: "number" },
				],
			},
		}),
	});
};

const testClock = () => {
	const clock = createTestRyotClock();
	clocks.push(clock);
	return clock;
};
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const viewRequests = (page: ReturnType<typeof mountPluginPage>, result?: "ids" | "count") =>
	page
		.queryRequests("savedView")
		.filter(({ request: { source } }) => source.kind === "savedView" && source.result === result);

const browserRequest = (page: ReturnType<typeof mountPluginPage>, index: number) =>
	Effect.gen(function* () {
		yield* Effect.promise(() =>
			waitFor(() => expect(viewRequests(page).length).toBeGreaterThan(index)),
		);
		const request = viewRequests(page)[index];
		if (!request) {
			return yield* Effect.die(new Error(`Entity browser request ${index} was not issued`));
		}
		return request;
	});

const replyBrowser = (
	page: ReturnType<typeof mountPluginPage>,
	requestId: string,
	items: readonly Record<string, unknown>[],
	hasMore = false,
	nextCursor: null | string = null,
) =>
	page.replyQuery(requestId, {
		outcome: "success",
		response: browserPage(items, hasMore, nextCursor),
	});

const answerBrowser = (
	page: ReturnType<typeof mountPluginPage>,
	answered: Set<string>,
	items: readonly Record<string, unknown>[],
	hasMore = false,
	nextCursor: null | string = null,
) =>
	waitFor(() => {
		const pending = viewRequests(page).filter(({ requestId }) => !answered.has(requestId));
		expect(pending.length).toBeGreaterThan(0);
		for (const request of pending) {
			answered.add(request.requestId);
			page.replyQuery(request.requestId, {
				outcome: "success",
				response: browserPage(items, hasMore, nextCursor),
			});
		}
	});

const covers = (count: number) => ({
	type: "rows",
	pageInfo: { limit: 4, hasMore: false, nextCursor: null },
	items: Array.from({ length: count }, (_, index) => ({
		id: `member-${index}`,
		image: { type: "remote", url: `https://example.com/${index}.jpg` },
	})),
});

const selectionButton = (name: string) =>
	within(screen.getByRole("region", { name: "Selection" })).getByRole("button", { name });

const pictures = (id: string) => document.querySelectorAll(`[data-entity-id="${id}"] img`).length;

describe("entity browser", () => {
	afterEach(() => {
		disposePluginBridges();
		return Promise.all(clocks.splice(0).map((clock) => clock.dispose()));
	});

	it.live(
		"adds every loaded result to a collection through the kernel collection members screen",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser();
				yield* Effect.promise(() =>
					answerBrowser(page, answered, [
						browserRow("item-1", "Example"),
						browserRow("item-2", "Second"),
					]),
				);
				yield* chooseMenuItem("More actions", "Select");
				const selection = screen.getByRole("region", { name: "Selection" });
				expect(within(selection).getByRole("button", { name: "Add to collection" })).toHaveProperty(
					"disabled",
					true,
				);
				fireEvent.click(within(selection).getByRole("button", { name: "Select all 2" }));
				expect(selection.textContent).toContain("2 selected");
				fireEvent.click(within(selection).getByRole("button", { name: "Add to collection" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual<unknown>(
							objectContaining({
								kind: "add",
								entityIds: ["item-1", "item-2"],
								type: "change-collection-members-screen",
							}),
						),
					),
				);
				expect(viewRequests(page, "ids")).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"resumes a bulk action at the part that failed and starts over for a new selection",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({
					bulkActions: [
						{
							key: "remove",
							icon: "trash-2",
							operationSlug: "change-library",
							label: kernelMessage("common.action.remove"),
						},
					],
				});
				const ids = Array.from({ length: 21 }, (_, index) => `item-${index}`);
				const rows = ids.map((id) => browserRow(id, id));
				const operations = () =>
					page.clientMessages().filter((message) => message.type === "operation-request");
				const operation = (index: number) =>
					Effect.promise(() =>
						waitFor(() => {
							const request = operations()[index];
							assert(request);
							return request;
						}),
					);
				const succeed = (requestId: string) =>
					page.send({
						requestId,
						value: null,
						outcome: "success",
						type: "operation-result",
						committed: { events: [] },
					});

				yield* Effect.promise(() => answerBrowser(page, answered, rows));
				yield* chooseMenuItem("More actions", "Select");
				fireEvent.click(selectionButton("Select all 21"));
				fireEvent.click(selectionButton("Remove"));
				fireEvent.click(selectionButton("Remove"));

				const first = yield* operation(0);
				expect(first.input).toMatchObject({ entityIds: ids.slice(0, 20) });
				fireEvent.click(selectionButton("Remove"));
				succeed(first.requestId);
				const second = yield* operation(1);
				expect(second.input).toMatchObject({ entityIds: ["item-20"] });
				expect(new Set([undefined, first.idempotencyKey, second.idempotencyKey]).size).toBe(3);
				yield* Effect.promise(() => screen.findByText("20 of 21 done…"));
				expect(selectionButton("Remove")).toHaveProperty("disabled", true);

				page.send({
					outcome: "failure",
					reason: "transport",
					type: "operation-result",
					requestId: second.requestId,
				});
				yield* Effect.promise(() => answerBrowser(page, answered, rows.slice(20)));
				yield* Effect.promise(() =>
					screen.findByText("20 of 21 done. The rest couldn't be changed."),
				);
				fireEvent.click(selectionButton("Try again"));
				const retried = yield* operation(2);
				expect(retried).toEqual({ ...second, requestId: retried.requestId });

				succeed(retried.requestId);
				yield* Effect.promise(() => answerBrowser(page, answered, rows.slice(20)));
				yield* Effect.promise(() =>
					waitFor(() => expect(screen.queryByRole("region", { name: "Selection" })).toBeNull()),
				);
				expect(operations()).toHaveLength(3);

				yield* chooseMenuItem("More actions", "Select");
				fireEvent.click(selectionButton("Select all 1"));
				fireEvent.click(selectionButton("Remove"));
				const again = yield* operation(3);
				expect(again.input).toEqual(second.input);
				expect(again.idempotencyKey).not.toBe(second.idempotencyKey);
			}),
		testTimeout,
	);

	it.live(
		"offers New collection instead of an online search from an empty collections list",
		() =>
			Effect.gen(function* () {
				const page = openCollectionBrowser();
				yield* Effect.promise(() => answerBrowser(page, new Set(), []));
				yield* Effect.promise(() => screen.findByRole("heading", { name: "No collections yet" }));
				expect(screen.queryByRole("button", { name: "Search online" })).toBeNull();
				fireEvent.click(screen.getByRole("button", { name: "New collection" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual<unknown>(
							objectContaining({ type: "edit-collection-screen" }),
						),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"covers a collection with its first four pictures, or with one when it has fewer",
		() =>
			Effect.gen(function* () {
				const page = openCollectionBrowser();
				yield* Effect.promise(() =>
					answerBrowser(page, new Set(), [
						browserRow("full", "Full"),
						browserRow("short", "Short"),
						browserRow("empty", "Empty"),
					]),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(page.queryRequests("collections")).toHaveLength(1)),
				);
				page.replyQuery(page.queryRequests("collections")[0]?.requestId ?? "", {
					outcome: "success",
					response: {
						data: {
							collections: {
								type: "rows",
								pageInfo: { limit: 100, hasMore: false, nextCursor: null },
								items: [
									{ id: "full", members: covers(4) },
									{ id: "short", members: covers(2) },
									{ id: "empty", members: covers(0) },
								],
							},
						},
					},
				});
				yield* Effect.promise(() => waitFor(() => expect(pictures("full")).toBe(4)));
				expect(pictures("short")).toBe(1);
				expect(pictures("empty")).toBe(0);
			}),
		testTimeout,
	);

	it.live(
		"renders plugin presentation data from the ordered browser request",
		() =>
			Effect.gen(function* () {
				const presentation = defineEntityPresentation<string>({
					component: ({ data }) => <p>{`Presented ${data}`}</p>,
					prepare: ({ sources, references }) =>
						Result.all(
							Object.fromEntries(
								references.map(({ entityId }) => {
									const value = sources.get(entityId)?.["name"];
									return [
										entityId,
										typeof value === "string"
											? Result.succeed(value)
											: Result.fail(new Error("Missing presentation name")),
									];
								}),
							),
						),
				});
				const page = openBrowser({
					entityPresentations: [
						{
							layout: "grid",
							ownerPluginId: "fixture",
							entitySchemaSlug: "item",
							load: () => Promise.resolve(presentation),
						},
					],
				});
				const request = yield* browserRequest(page, 0);
				replyBrowser(page, request.requestId, [
					browserRow("item-2", "Second"),
					browserRow("item-1", "First"),
				]);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.container?.textContent).toContain("Presented SecondPresented First"),
					),
				);
				expect(viewRequests(page)).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"navigates to the configured plugin route instead of opening provider search",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({ direct: true, search: "search=ignored-query" });
				yield* Effect.promise(() => answerBrowser(page, answered, []));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(screen.getByRole("heading", { name: "No matches in All Items" })).toBeTruthy(),
					),
				);

				fireEvent.click(screen.getByRole("button", { name: "Add" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual<unknown>({
							mode: "push",
							type: "navigate",
							target: {
								search: "",
								kind: "plugin-route",
								path: "/items/item-1",
								packageId: "test/target",
							},
						}),
					),
				);
				expect(page.clientMessages()).not.toContainEqual(
					objectContaining({ type: "pick-entity-screen" }),
				);
			}),
		testTimeout,
	);

	it.live(
		"offers an online search that seeds the provider query when nothing matches",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({ search: "search=example" });
				yield* Effect.promise(() => answerBrowser(page, answered, []));

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(screen.getByRole("heading", { name: "No matches in All Items" })).toBeTruthy(),
					),
				);
				fireEvent.click(screen.getByRole("button", { name: /Search online for/ }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual<unknown>(
							objectContaining({
								initialQuery: "example",
								type: "pick-entity-screen",
								schema: { slug: "item", owner: { kind: "plugin", pluginId: "fixture" } },
							}),
						),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"never counts results before they arrive",
		() =>
			Effect.gen(function* () {
				const page = openBrowser();
				yield* browserRequest(page, 0);
				screen.getByText("Loading…");
				expect(screen.queryByText(/^0 items/)).toBeNull();
				yield* Effect.promise(() => answerBrowser(page, new Set(), [browserRow("item-1", "One")]));
				yield* Effect.promise(() => screen.findByText(/^1 item/));
			}),
		testTimeout,
	);

	it.live(
		"debounces draft search for 300ms instead of querying per keystroke",
		() =>
			Effect.gen(function* () {
				const clock = testClock();
				const answered = new Set<string>();
				const page = openBrowser({ clock, search: "panel=details" });
				yield* Effect.promise(() =>
					answerBrowser(page, answered, [browserRow("item-1", "Example")]),
				);
				const search = screen.getByRole("searchbox", { name: "Search All Items" });

				fireEvent.change(search, { target: { value: "p" } });
				fireEvent.change(search, { target: { value: "pi" } });
				fireEvent.change(search, { target: { value: "pir" } });
				expect(viewRequests(page)).toHaveLength(1);
				yield* Effect.promise(() => clock.advance(299));
				expect(viewRequests(page)).toHaveLength(1);

				yield* Effect.promise(() => clock.advance(1));
				const request = yield* browserRequest(page, 1);
				expect(yield* encodeJson(request.request)).toContain("pir");
				replyBrowser(page, request.requestId, [browserRow("item-2", "Pir sample")]);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual({
							mode: "replace",
							type: "page-search",
							update: { sort: null, filters: null, search: "pir" },
						}),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"preserves ongoing typing when a completed search is echoed through the URL",
		() =>
			Effect.gen(function* () {
				const clock = testClock();
				const page = openBrowser({ clock });
				const initial = yield* browserRequest(page, 0);
				replyBrowser(page, initial.requestId, [browserRow("item-1", "One")]);
				const search = yield* Effect.promise(() =>
					screen.findByRole<HTMLInputElement>("searchbox", { name: "Search All Items" }),
				);
				search.focus();
				fireEvent.change(search, { target: { value: "the" } });
				yield* Effect.promise(() => clock.advance(300));
				const request = yield* browserRequest(page, 1);
				fireEvent.change(search, { target: { value: "the journal" } });
				replyBrowser(page, request.requestId, []);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual({
							mode: "replace",
							type: "page-search",
							update: { sort: null, filters: null, search: "the" },
						}),
					),
				);
				page.navigate(routeLocation("/v/all-items", "search=the"));
				yield* Effect.promise(() => waitFor(() => expect(search.value).toBe("the journal")));
				expect(document.activeElement).toBe(search);
				yield* Effect.promise(() => clock.advance(300));
				const next = yield* browserRequest(page, 2);
				expect(yield* encodeJson(next.request)).toContain("the journal");
			}),
		testTimeout,
	);

	it.live(
		"keeps a newer committed search when an older URL update arrives",
		() =>
			Effect.gen(function* () {
				const clock = testClock();
				const page = openBrowser({ clock });
				const initial = yield* browserRequest(page, 0);
				replyBrowser(page, initial.requestId, [browserRow("item-1", "One")]);
				const search = yield* Effect.promise(() =>
					screen.findByRole<HTMLInputElement>("searchbox", { name: "Search All Items" }),
				);
				fireEvent.change(search, { target: { value: "the" } });
				yield* Effect.promise(() => clock.advance(300));
				const first = yield* browserRequest(page, 1);
				replyBrowser(page, first.requestId, []);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual({
							mode: "replace",
							type: "page-search",
							update: { sort: null, filters: null, search: "the" },
						}),
					),
				);
				fireEvent.change(search, { target: { value: "the journal" } });
				yield* Effect.promise(() => clock.advance(300));
				const second = yield* browserRequest(page, 2);
				page.navigate(routeLocation("/v/all-items", "search=the"));
				replyBrowser(page, second.requestId, []);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(page.clientMessages()).toContainEqual({
							mode: "replace",
							type: "page-search",
							update: { sort: null, filters: null, search: "the journal" },
						}),
					),
				);
				expect(search.value).toBe("the journal");
				page.navigate(routeLocation("/v/all-items", "search=the+journal"));
				page.navigate(routeLocation("/v/all-items", "search=the"));
				yield* Effect.promise(() => waitFor(() => expect(search.value).toBe("the")));
			}),
		testTimeout,
	);

	it.live(
		"commits Enter immediately and debounces clearing the draft",
		() =>
			Effect.gen(function* () {
				const clock = testClock();
				const answered = new Set<string>();
				const page = openBrowser({ clock });
				yield* Effect.promise(() =>
					answerBrowser(page, answered, [browserRow("item-1", "Example")]),
				);
				const search = screen.getByRole("searchbox", { name: "Search All Items" });

				fireEvent.change(search, { target: { value: "example" } });
				fireEvent.keyDown(search, { key: "Enter" });
				const searched = yield* browserRequest(page, 1);
				replyBrowser(page, searched.requestId, [browserRow("item-1", "Example")]);
				fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							screen.getByRole("searchbox", { name: "Search All Items" }).getAttribute("value"),
						).toBe(""),
					),
				);
				expect(viewRequests(page)).toHaveLength(2);

				yield* Effect.promise(() => clock.advance(300));
				yield* browserRequest(page, 2);
			}),
		testTimeout,
	);

	it.live(
		"applies external URL search to both the draft and committed query",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({ search: "panel=details" });
				yield* Effect.promise(() =>
					answerBrowser(page, answered, [browserRow("item-1", "Example")]),
				);

				page.navigate(routeLocation("/v/all-items", "panel=details&search=external"));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							screen.getByRole("searchbox", { name: "Search All Items" }).getAttribute("value"),
						).toBe("external"),
					),
				);
				const request = yield* browserRequest(page, 1);
				expect(yield* encodeJson(request.request)).toContain("external");
			}),
		testTimeout,
	);

	it.live(
		"requests one cursor page per load-more click and never before a click",
		() =>
			Effect.gen(function* () {
				const page = openBrowser();
				const first = yield* browserRequest(page, 0);
				replyBrowser(page, first.requestId, [browserRow("item-1", "One")], true, "cursor-1");
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(screen.getByRole("button", { name: "Load more results" })).toBeTruthy(),
					),
				);
				expect(viewRequests(page)).toHaveLength(1);

				fireEvent.click(screen.getByRole("button", { name: "Load more results" }));
				const second = yield* browserRequest(page, 1);
				expect(
					screen.getByRole("button", { name: "Loading more results" }).getAttribute("aria-busy"),
				).toBe("true");
				expect(yield* encodeJson(second.request)).toContain("cursor-1");
				replyBrowser(page, second.requestId, [browserRow("item-2", "Two")], true, "cursor-2");
				yield* Effect.promise(() =>
					waitFor(() => expect(page.container?.textContent).toContain("2+ items")),
				);
				expect(viewRequests(page)).toHaveLength(2);

				fireEvent.click(screen.getByRole("button", { name: "Load more results" }));
				const third = yield* browserRequest(page, 2);
				expect(yield* encodeJson(third.request)).toContain("cursor-2");
			}),
		testTimeout,
	);

	it.live(
		"refreshes a one-page browser with exactly one page",
		() =>
			Effect.gen(function* () {
				const page = openBrowser();
				const first = yield* browserRequest(page, 0);
				replyBrowser(page, first.requestId, [browserRow("item-1", "Original")], true, "cursor-1");
				yield* Effect.promise(() =>
					waitFor(() => expect(page.container?.textContent).toContain("Original")),
				);

				page.send({ type: "page-refresh" });
				const refreshed = yield* browserRequest(page, 1);
				expect(page.container?.textContent).toContain("Original");
				expect(
					screen.getByRole("button", { name: "Load more results" }).getAttribute("aria-busy"),
				).toBeNull();
				expect(screen.queryByRole("button", { name: "Loading more results" })).toBeNull();
				replyBrowser(
					page,
					refreshed.requestId,
					[browserRow("item-2", "Refreshed")],
					true,
					"fresh-1",
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(page.container?.textContent).toContain("Refreshed")),
				);
				expect(viewRequests(page)).toHaveLength(2);
			}),
		testTimeout,
	);

	it.live(
		"does not leak loaded state between mounts of the same saved view",
		() =>
			Effect.gen(function* () {
				const firstPage = openBrowser({ savedViewId: "shared-view" });
				const first = yield* browserRequest(firstPage, 0);
				replyBrowser(
					firstPage,
					first.requestId,
					[browserRow("item-old", "Old mount")],
					true,
					"old-1",
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(screen.getByRole("button", { name: "Load more results" })).toBeTruthy(),
					),
				);
				fireEvent.click(screen.getByRole("button", { name: "Load more results" }));
				const second = yield* browserRequest(firstPage, 1);
				replyBrowser(firstPage, second.requestId, [browserRow("item-old-2", "Old second page")]);
				yield* Effect.promise(() =>
					waitFor(() => expect(firstPage.container?.textContent).toContain("Old second page")),
				);
				firstPage.dispose();

				const secondPage = openBrowser({ savedViewId: "shared-view" });
				expect(secondPage.container?.textContent).not.toContain("Old mount");
				const fresh = yield* browserRequest(secondPage, 0);
				replyBrowser(
					secondPage,
					fresh.requestId,
					[browserRow("item-new", "New mount")],
					true,
					"new-1",
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(secondPage.container?.textContent).toContain("New mount")),
				);
				secondPage.send({ type: "page-refresh" });
				const refresh = yield* browserRequest(secondPage, 1);
				replyBrowser(
					secondPage,
					refresh.requestId,
					[browserRow("item-new", "New mount refreshed")],
					true,
					"newer-1",
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(secondPage.container?.textContent).toContain("New mount refreshed")),
				);
				expect(viewRequests(secondPage)).toHaveLength(2);
			}),
		testTimeout,
	);
});

const statusRule = { field: "status", operator: "anyOf", values: ["archived"] } as const;
const yearRule = { min: 1990, max: 2000, field: "year", operator: "between" } as const;

const filtersParam = (filter: unknown) =>
	`filters=${Buffer.from(JSON.stringify(filter)).toString("base64url")}`;

const pageSearchUpdates = (page: ReturnType<typeof mountPluginPage>) =>
	page.clientMessages().flatMap((message) => (message.type === "page-search" ? [message] : []));

const lastFiltersUpdate = (page: ReturnType<typeof mountPluginPage>) =>
	pageSearchUpdates(page)
		.map(({ update }) => update["filters"])
		.at(-1);

const decodeFiltersUpdate = (encoded: null | string | undefined): unknown =>
	typeof encoded === "string"
		? JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
		: encoded;

const openFilters = (name = "Filters") =>
	Effect.gen(function* () {
		fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${name}`) }));
		return yield* Effect.promise(() => waitFor(() => screen.getByRole("dialog", { name })));
	});

const chooseOption = (name: string) =>
	Effect.gen(function* () {
		const option = yield* Effect.promise(() => screen.findByRole("option", { name }));
		fireEvent.pointerDown(option, { pointerType: "mouse" });
		fireEvent.click(option);
	});

const selectBrowserSort = (label: string) =>
	Effect.gen(function* () {
		fireEvent.click(screen.getByRole("combobox", { name: /^Sort by/ }));
		yield* chooseOption(label);
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("listbox", { name: /^Sort by/ })).toBeNull()),
		);
	});

const addFilter = (field: string, position = 1) =>
	Effect.gen(function* () {
		fireEvent.click(screen.getByRole("combobox", { name: /^Add filter/ }));
		yield* chooseOption(field);
		return yield* Effect.promise(() =>
			waitFor(() => screen.getByRole("group", { name: `Filter ${position}` })),
		);
	});

const replyChoices = (
	page: ReturnType<typeof mountPluginPage>,
	requestId: string,
	items: readonly { readonly id: string; readonly name: string }[],
) =>
	page.replyQuery(requestId, {
		outcome: "success",
		response: {
			data: {
				choices: {
					type: "aggregate",
					items: items.map((item) => ({ ...item, links: 1 })),
					pageInfo: { limit: 50, hasMore: false, nextCursor: null },
				},
			},
		},
	});

describe("entity browser sorting", () => {
	afterEach(() => disposePluginBridges());

	it.live(
		"publishes a persisted-source sort only after a successful retry and restores it on navigation",
		() =>
			Effect.gen(function* () {
				const search = `keep=1&layout=table&search=sample&${filtersParam(statusRule)}`;
				const page = openBrowser({ search });
				const first = yield* browserRequest(page, 0);
				replyBrowser(page, first.requestId, [browserRow("one", "Sample")]);
				yield* openFilters();
				yield* selectBrowserSort("Name");
				const sorted = yield* browserRequest(page, 1);
				expect(sorted.request).toEqual({ ...first.request, sort: "name-asc" });
				page.replyQuery(sorted.requestId, { outcome: "failure", reason: "query-failed" });
				yield* Effect.promise(() => screen.findByText("Couldn't load this view."));
				expect(pageSearchUpdates(page)).toEqual([]);
				fireEvent.click(screen.getByRole("button", { name: "Close" }));
				fireEvent.click(screen.getByRole("button", { name: "Try again" }));
				const retried = yield* browserRequest(page, 2);
				expect(retried.request).toEqual(sorted.request);
				replyBrowser(page, retried.requestId, [browserRow("one", "Sample")]);
				yield* Effect.promise(() => waitFor(() => expect(pageSearchUpdates(page)).toHaveLength(1)));
				expect(pageSearchUpdates(page)[0]).toMatchObject({
					mode: "replace",
					update: { sort: "name-asc", search: "sample" },
				});
				expect(decodeFiltersUpdate(lastFiltersUpdate(page))).toEqual(statusRule);
				expect(Object.keys(pageSearchUpdates(page)[0]?.update ?? {}).sort()).toEqual([
					"filters",
					"search",
					"sort",
				]);
				const published = `${search}&sort=name-asc`;
				page.navigate(routeLocation("/v/all-items", published));
				yield* openFilters();
				fireEvent.click(screen.getByRole("button", { name: "Sort direction: A–Z" }));
				const descending = yield* browserRequest(page, 3);
				expect(descending.request).toEqual({ ...first.request, sort: "name-desc" });
				page.navigate(routeLocation("/v/all-items", search));
				yield* Effect.promise(() =>
					screen.findByRole("combobox", { name: "Sort by: Default order" }),
				);
				replyBrowser(page, descending.requestId, [browserRow("two", "Sample Z")]);
				page.navigate(routeLocation("/v/all-items", published));
				yield* Effect.promise(() => screen.findByRole("button", { name: "Sort direction: A–Z" }));
				fireEvent.click(screen.getByRole("button", { name: "Close" }));
				expect(screen.getByRole("radio", { name: "Table view" }).getAttribute("aria-checked")).toBe(
					"true",
				);
				expect(
					screen.getByRole("searchbox", { name: "Search All Items" }).getAttribute("value"),
				).toBe("sample");
				yield* waitForMessagePortMacrotask;
				expect(pageSearchUpdates(page)).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"restarts pagination with the new sort and preserves search and filters",
		() =>
			Effect.gen(function* () {
				const page = openBrowser({ search: `search=sample&${filtersParam(statusRule)}` });
				const first = yield* browserRequest(page, 0);
				replyBrowser(page, first.requestId, [browserRow("one", "Sample")], true, "old-page");
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Load more results" })),
				);
				const second = yield* browserRequest(page, 1);
				replyBrowser(page, second.requestId, [browserRow("two", "Sample second")]);
				yield* Effect.promise(() => screen.findByText("2 results"));
				yield* openFilters();
				yield* selectBrowserSort("Start year");
				const descending = yield* browserRequest(page, 2);
				expect(descending.request).toMatchObject({
					sort: "year-desc",
					pages: { savedView: { limit: 2 } },
				});
				const encoded = yield* encodeJson(descending.request);
				expect(encoded).toContain("sample");
				expect(encoded).toContain('"archived"');
				expect(encoded).not.toContain("old-page");
				replyBrowser(page, descending.requestId, [browserRow("three", "Sample latest")]);
				yield* Effect.promise(() =>
					waitFor(() => expect(pageSearchUpdates(page).at(-1)?.update["sort"]).toBe("year-desc")),
				);
				expect(pageSearchUpdates(page).at(-1)?.update["search"]).toBe("sample");
				expect(decodeFiltersUpdate(lastFiltersUpdate(page))).toEqual(statusRule);
			}),
		testTimeout,
	);
});

describe("entity browser filters", () => {
	afterEach(() => disposePluginBridges());

	it.live(
		"shares the page and pending count across unrelated location and dialog updates",
		() =>
			Effect.gen(function* () {
				const search = filtersParam(statusRule);
				const page = openBrowser({ search });
				const first = yield* browserRequest(page, 0);
				replyBrowser(page, first.requestId, [browserRow("item-1", "One")], true, "cursor-1");
				const count = yield* Effect.promise(() =>
					waitFor(() => {
						const request = viewRequests(page, "count")[0];
						if (request === undefined) {
							throw new Error("Count request was not issued");
						}
						return request;
					}),
				);

				page.navigate(routeLocation("/v/all-items", `${search}&panel=details`));
				yield* openFilters();
				yield* waitForMessagePortMacrotask;
				expect(viewRequests(page)).toHaveLength(1);
				expect(viewRequests(page, "count")).toHaveLength(1);
				expect(screen.getByText("1+ results")).toBeTruthy();

				page.replyQuery(count.requestId, {
					outcome: "success",
					response: { data: { savedView: { type: "aggregate", items: [{ count: 9 }] } } },
				});
				yield* Effect.promise(() => screen.findByText("9 results"));
				fireEvent.click(screen.getByRole("button", { name: "Close" }));
				page.navigate(routeLocation("/v/all-items", search));
				yield* openFilters();
				yield* waitForMessagePortMacrotask;
				expect(viewRequests(page)).toHaveLength(1);
				expect(viewRequests(page, "count")).toHaveLength(1);
				expect(screen.getByText("9 results")).toBeTruthy();
			}),
		testTimeout,
	);

	it.live(
		"keeps an incomplete rule out of the query",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser();
				yield* Effect.promise(() => answerBrowser(page, answered, [browserRow("item-1", "One")]));
				yield* openFilters();
				yield* addFilter("Year");
				expect(viewRequests(page)).toHaveLength(1);
				expect(lastFiltersUpdate(page)).toBeUndefined();
				fireEvent.click(screen.getByRole("button", { name: "Close" }));
				yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Filters, 0 active filters" }),
				);
			}),
		testTimeout,
	);

	it.live(
		"removes a rule from its chip and clears every filter",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({
					search: filtersParam({ type: "and", filters: [statusRule, yearRule] }),
				});
				yield* Effect.promise(() => answerBrowser(page, answered, [browserRow("item-1", "One")]));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(screen.getByRole("group", { name: "Active filters" }).textContent).toContain(
							"Year is between 1990 and 2000",
						),
					),
				);
				expect(screen.getByRole("button", { name: "Filters, 2 active filters" })).toBeTruthy();

				fireEvent.click(screen.getByRole("button", { name: "Remove Status filter" }));
				const single = yield* browserRequest(page, 1);
				replyBrowser(page, single.requestId, [browserRow("item-1", "One")]);
				yield* Effect.promise(() =>
					waitFor(() => expect(decodeFiltersUpdate(lastFiltersUpdate(page))).toEqual(yearRule)),
				);

				fireEvent.click(screen.getByRole("button", { name: "Clear" }));
				const cleared = yield* browserRequest(page, 2);
				replyBrowser(page, cleared.requestId, [browserRow("item-1", "One")]);
				yield* Effect.promise(() => waitFor(() => expect(lastFiltersUpdate(page)).toBeNull()));
				expect(screen.queryByRole("group", { name: "Active filters" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"toggles the group between match all and match any",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({
					search: filtersParam({ type: "and", filters: [statusRule, yearRule] }),
				});
				yield* Effect.promise(() => answerBrowser(page, answered, [browserRow("item-1", "One")]));
				yield* openFilters();
				fireEvent.click(screen.getByRole("radio", { name: "Match any" }));
				const request = yield* browserRequest(page, 1);
				replyBrowser(page, request.requestId, [browserRow("item-1", "One")]);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(decodeFiltersUpdate(lastFiltersUpdate(page))).toEqual({
							type: "or",
							filters: [statusRule, yearRule],
						}),
					),
				);
				fireEvent.click(screen.getByRole("button", { name: "Close" }));
				expect(screen.getByRole("group", { name: "Active filters" }).textContent).toContain(
					"Match any",
				);
			}),
		testTimeout,
	);

	it.live(
		"offers Clear filters when the applied filters match nothing",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({ search: filtersParam(statusRule) });
				yield* Effect.promise(() => answerBrowser(page, answered, []));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(screen.getByRole("heading", { name: "No matches in All Items" })).toBeTruthy(),
					),
				);
				expect(page.container?.textContent).toContain("match the current filters");
				fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
				const request = yield* browserRequest(page, 1);
				replyBrowser(page, request.requestId, [browserRow("item-1", "One")]);
				yield* Effect.promise(() => waitFor(() => expect(lastFiltersUpdate(page)).toBeNull()));
			}),
		testTimeout,
	);

	it.live(
		"counts the matches of the applied filter",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({ search: filtersParam(statusRule) });
				yield* Effect.promise(() =>
					answerBrowser(page, answered, [browserRow("item-1", "One")], true, "cursor-1"),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(viewRequests(page, "count")).toHaveLength(1)),
				);
				const count = viewRequests(page, "count")[0];
				const document = yield* encodeJson(count?.request);
				expect(document).toContain('"archived"');
				expect(document).toContain("status");
			}),
		testTimeout,
	);

	it.live(
		"shows a nested filter as one removable custom chip",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({
					search: filtersParam({
						type: "and",
						filters: [statusRule, { type: "or", filters: [yearRule, statusRule] }],
					}),
				});
				yield* Effect.promise(() => answerBrowser(page, answered, [browserRow("item-1", "One")]));
				yield* Effect.promise(() =>
					waitFor(() => expect(screen.getByRole("button", { name: "Custom filter" })).toBeTruthy()),
				);
				expect(screen.getByRole("button", { name: "Filters, 1 active filter" })).toBeTruthy();
				fireEvent.click(screen.getByRole("button", { name: "Remove custom filter" }));
				const request = yield* browserRequest(page, 1);
				replyBrowser(page, request.requestId, [browserRow("item-1", "One")]);
				yield* Effect.promise(() => waitFor(() => expect(lastFiltersUpdate(page)).toBeNull()));
			}),
		testTimeout,
	);

	it.live(
		"labels relationship chips with resolved names and the count form while pending",
		() =>
			Effect.gen(function* () {
				const answered = new Set<string>();
				const page = openBrowser({
					search: filtersParam({ field: "authors", operator: "anyOf", values: ["p-1", "p-2"] }),
				});
				yield* Effect.promise(() => answerBrowser(page, answered, [browserRow("item-1", "One")]));
				const lookup = yield* Effect.promise(() =>
					waitFor(() => {
						const found = page.queryRequests("choices").at(-1);
						if (!found) {
							throw new Error("No choices lookup was issued");
						}
						return found;
					}),
				);
				const document = yield* encodeJson(lookup.request);
				expect(document).toContain("p-1");
				expect(document).toContain("p-2");
				expect(screen.getByRole("group", { name: "Active filters" }).textContent).toContain(
					"Authors: 2 selected",
				);
				expect(page.container?.textContent).not.toContain("p-1");
				replyChoices(page, lookup.requestId, [
					{ id: "p-1", name: "Ann" },
					{ id: "p-2", name: "Bo" },
				]);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(screen.getByRole("group", { name: "Active filters" }).textContent).toContain(
							"Authors includes any of Ann or Bo",
						),
					),
				);
			}),
		testTimeout,
	);
});
