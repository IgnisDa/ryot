import { afterEach, describe, expect } from "bun:test";

import type { RyotClientAdapter } from "@ryot-io/plugin-client-sdk";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import {
	decodeGroupSummary,
	groupMemberPageData,
	groupMemberRow,
} from "../../tests/client/group/fixtures";
import { groupFixtureSchema } from "../../tests/client/group/schema-fixture";
import { flushRyotClient, mountRyotClient } from "../../tests/client/test-support";

const noopAdapter = { query: () => Effect.succeed({}) };

const renderBody = (summary = decodeGroupSummary()) =>
	mountRyotClient(
		noopAdapter,
		<groupFixtureSchema.ScreenBody
			compact
			safeAreaTop={0}
			refresh={() => undefined}
			refreshOverview={() => undefined}
			state={{ summary, status: "ready" }}
			overview={{ status: "ready", overview: undefined }}
			panels={{ activity: null, members: <p>Member rows</p> }}
		/>,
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
	it("reports completed members on the rail and the parts as a fact", () => {
		const { unmount, container } = renderBody();

		expect(container.textContent).toContain("2 of 5 watched");
		expect(container.querySelector('[style="width: 40%;"]')).not.toBeNull();
		expect(container.textContent).toContain("5 books");
		unmount();
	});

	it("leaves out progress while the number of parts is still being fetched", () => {
		const { unmount, container } = renderBody(
			decodeGroupSummary({
				parts: null,
				memberCount: 1,
				completedMemberCount: 1,
				populationStatus: { state: "queued", availability: "none" },
			}),
		);

		expect(container.textContent).not.toContain("1 of 1 watched");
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
});
