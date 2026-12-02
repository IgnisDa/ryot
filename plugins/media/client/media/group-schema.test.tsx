import { afterEach, describe, expect } from "bun:test";

import type { RyotClientAdapter } from "@ryot-app/plugin-client-sdk";
import { Effect } from "@ryot-app/plugin-client-sdk/effect";
import { bindTestRequest } from "@ryot-app/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { getByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import {
	decodeCreditGroupOverview,
	decodeGroupActivity,
	decodeGroupSummary,
	groupMemberPageData,
	groupMemberRow,
} from "../../tests/client/group/fixtures";
import {
	creditGroupFixtureSchema,
	groupFixtureSchema,
} from "../../tests/client/group/schema-fixture";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import {
	clickRyotElement,
	flushRyotClient,
	mountRyotClient,
} from "../../tests/client/test-support";
import { mapMediaOverview } from "./overview-state";

const noopAdapter = { query: () => Effect.succeed({}) };

const renderBody = (summary = decodeGroupSummary()) =>
	mountRyotClient(
		noopAdapter,
		<groupFixtureSchema.ScreenBody
			compact
			safeAreaTop={0}
			settled={undefined}
			refresh={() => undefined}
			refreshOverview={() => undefined}
			state={{ summary, status: "ready" }}
			overview={{ status: "ready", overview: undefined }}
			panels={{ activity: null, members: <p>Member rows</p> }}
		/>,
	);

const selectTab = (container: HTMLElement, name: string) =>
	clickRyotElement(getByRole(container, "tab", { name }));

const loadMore = (container: HTMLElement) =>
	Array.from(container.querySelectorAll("button")).find(
		(button) => button.textContent === "Load more",
	);

const pagingAdapter = () => {
	const documents: unknown[] = [];
	const adapter: Partial<RyotClientAdapter> = {
		watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
		query: (document) => {
			documents.push(bindTestRequest(document));
			return Effect.succeed(
				JSON.stringify(bindTestRequest(document)).includes("cursor-1")
					? groupMemberPageData({
							members: [groupMemberRow({ position: 3, id: "member-3", name: "Revolutions" })],
						})
					: groupMemberPageData({
							nextCursor: "cursor-1",
							members: [
								groupMemberRow({
									position: 1,
									id: "member-1",
									name: "The Matrix",
									isInMediaLibrary: true,
								}),
								groupMemberRow({ position: null, id: "member-2", name: "Reloaded" }),
							],
						}),
			);
		},
	};
	return { adapter, documents };
};

afterEach(() => {
	document.body.innerHTML = "";
});

describe("group detail screen", () => {
	it("opens on the members tab ahead of the overview and activity", () => {
		const { unmount, container } = renderBody();

		expect(
			Array.from(container.querySelectorAll('[role="tab"]')).map(({ textContent }) => textContent),
		).toEqual(["Books", "Overview", "Activity"]);
		expect(getByRole(container, "tab", { name: "Books" }).getAttribute("aria-selected")).toBe(
			"true",
		);
		expect(container.textContent).toContain("Member rows");
		unmount();
	});

	it("reports completed members on the rail and the parts as a fact", () => {
		const { unmount, container } = renderBody();

		expect(container.textContent).toContain("Status: ");
		expect(container.textContent).toContain("2 of 5 watched");
		expect(container.querySelector('[style="width: 40%;"]')).not.toBeNull();
		expect(container.textContent).toContain("5 books");
		unmount();
	});

	it("hides the status row when the group has no members", () => {
		const { unmount, container } = renderBody(
			decodeGroupSummary({ memberCount: 0, completedMemberCount: 0 }),
		);

		expect(container.textContent).not.toContain("Status: ");
		unmount();
	});

	it("draws the first member's cover when the group has no images of its own", () => {
		const { unmount, container } = renderBody();

		expect(container.querySelector('img[src="https://images.test/matrix.jpg"]')).not.toBeNull();
		unmount();
	});

	it("explains an overview with neither images nor credits", () => {
		const { unmount, container } = renderBody(decodeGroupSummary({ memberImage: null }));
		selectTab(container, "Overview");

		expect(container.textContent).toContain("Nothing more to show");
		expect(container.textContent).toContain("No images or credits yet.");
		unmount();
	});

	it("issues no overview query without credits and renders the credit columns with them", () => {
		expect(groupFixtureSchema.overviewQuery).toBeUndefined();
		expect(creditGroupFixtureSchema.overviewQuery).not.toBeUndefined();

		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<creditGroupFixtureSchema.ScreenBody
				compact
				safeAreaTop={0}
				settled={undefined}
				refresh={() => undefined}
				refreshOverview={() => undefined}
				panels={{ members: null, activity: null }}
				state={{ status: "ready", summary: decodeGroupSummary() }}
				overview={mapMediaOverview(readyQueryResult(decodeCreditGroupOverview()))}
			/>,
		);
		selectTab(container, "Overview");

		expect(container.textContent).toContain("Artists");
		expect(container.textContent).toContain("Nina Simone");
		expect(getByRole(container, "button", { name: "View all companies" })).toBeDefined();
		expect(container.textContent).not.toContain("Nothing more to show");
		unmount();
	});
});

describe("group members tab", () => {
	it.live(
		"numbers each member by its position in the group",
		() =>
			Effect.gen(function* () {
				const { adapter } = pagingAdapter();
				const view = mountRyotClient(
					adapter,
					<groupFixtureSchema.MembersTab compact entityId="group-1" />,
				);
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("The Matrix")),
				);

				const articles = Array.from(view.container.querySelectorAll("article"));
				expect(
					articles.map((article) => article.querySelector(":scope > span")?.textContent ?? null),
				).toEqual(["1", null]);
				expect(articles[0]?.querySelector('[aria-label="In your library"]')).not.toBeNull();
				expect(articles[1]?.querySelector('[aria-label="In your library"]')).toBeNull();
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"appends the next page without refetching the page already on screen",
		() =>
			Effect.gen(function* () {
				const { adapter, documents } = pagingAdapter();
				const view = mountRyotClient(
					adapter,
					<groupFixtureSchema.MembersTab compact entityId="group-1" />,
				);
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("The Matrix")),
				);

				const control = loadMore(view.container);
				if (control === undefined) {
					throw new Error("Expected the load more control");
				}
				clickRyotElement(control);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Revolutions")),
				);
				expect(view.container.textContent).toContain("The Matrix");
				expect(documents).toHaveLength(2);
				expect(loadMore(view.container)).toBeUndefined();
				view.unmount();
			}),
		testTimeout,
	);
});

const renderActivity = (state: Parameters<typeof groupFixtureSchema.Activity>[0]["state"]) =>
	mountRyotClient(
		noopAdapter,
		<groupFixtureSchema.Activity
			compact
			state={state}
			entityId="media-1"
			refresh={() => undefined}
		/>,
	);

describe("group activity tab", () => {
	it("lists the group's reviews", () => {
		const { unmount, container } = renderActivity(
			groupFixtureSchema.mapActivity(readyQueryResult(decodeGroupActivity())),
		);

		expect(container.textContent).toContain("Reviews");
		expect(container.textContent).toContain("Reviewed this collection");
		unmount();
	});

	it("invites a review when nothing was recorded", () => {
		const { unmount, container } = renderActivity(
			groupFixtureSchema.mapActivity(
				readyQueryResult(decodeGroupActivity({ events: [], reviewCount: 0, collectionEvents: [] })),
			),
		);

		expect(container.textContent).toContain("No activity yet");
		expect(container.textContent).toContain("Rate or review");
		unmount();
	});
});
