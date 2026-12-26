import { afterEach, describe, expect } from "bun:test";

import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { findByRole, getByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { catalogMessage } from "../../shared/messages.generated";
import { showRecipes } from "../../shared/show-recipes";
import { rowsResult } from "../../tests/client/query-result-fixture";
import { showPersonRow } from "../../tests/client/show/overview-fixture";
import {
	clickRyotElement,
	flushRyotClient,
	mountRyotClient,
} from "../../tests/client/test-support";
import { createMediaCreditsQuery, MediaCreditsButton } from "./credits";

const query = createMediaCreditsQuery(
	showRecipes.peopleRecipe,
	({ entityId }) => ({ entityId }),
	"people",
);
const personRow = {
	...showPersonRow,
	isGuest: null,
	creditKinds: null,
	departments: null,
	isUncredited: null,
};

const button = (
	<MediaCreditsButton
		compact
		query={query}
		kind="people"
		aspect="square"
		safeAreaTop={12}
		input={{ entityId: "show-1" }}
		title={catalogMessage("credits.cast-crew")}
		unlinked={[{ role: "Writer", name: "Unlinked Writer" }]}
	/>
);

afterEach(() => {
	document.body.innerHTML = "";
});

describe("credit lists", () => {
	it.live(
		"loads on open, appends credits, and restores trigger focus on close",
		() =>
			Effect.gen(function* () {
				let requests = 0;
				const view = mountRyotClient(
					{
						watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
						query: (document) => {
							requests += 1;
							const next = JSON.stringify(bindTestRequest(document)).includes("cursor-1");
							return Effect.succeed({
								data: {
									people: rowsResult(
										[next ? { ...personRow, id: "person-2", name: "Second Person" } : personRow],
										{ limit: 30, hasMore: !next, nextCursor: next ? null : "cursor-1" },
									),
								},
							});
						},
					},
					button,
				);
				expect(requests).toBe(0);
				const trigger = getByRole(view.container, "button", { name: "View all people" });
				clickRyotElement(trigger);
				const dialog = getByRole(document.body, "dialog", { name: "Cast & crew" });
				const loadMore = yield* Effect.promise(() =>
					findByRole(dialog, "button", { name: "Load more" }),
				);
				clickRyotElement(loadMore);
				yield* Effect.promise(() => findByRole(dialog, "link", { name: "Open Second Person" }));
				expect(getByRole(dialog, "link", { name: "Open Owen Cooper" })).toBeDefined();
				expect(requests).toBe(2);
				clickRyotElement(getByRole(dialog, "button", { name: "Close credits" }));
				yield* Effect.promise(() => waitFor(() => expect(document.activeElement).toBe(trigger)));
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"shows a failed request and allows retry without closing the modal",
		() =>
			Effect.gen(function* () {
				let requests = 0;
				const view = mountRyotClient(
					{
						watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
						query: () => {
							requests += 1;
							return requests === 1
								? Effect.fail(new RyotClientError({ reason: "transport" }))
								: Effect.succeed({
										data: {
											people: rowsResult([], { limit: 30, hasMore: false, nextCursor: null }),
										},
									});
						},
					},
					button,
				);
				clickRyotElement(getByRole(view.container, "button", { name: "View all people" }));
				yield* Effect.promise(() => flushRyotClient());
				const dialog = getByRole(document.body, "dialog");
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.textContent).toContain("Couldn't load these credits")),
				);
				clickRyotElement(getByRole(dialog, "button", { name: "Try again" }));
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(dialog.textContent).toContain("No credits.")),
				);
				expect(dialog.textContent).toContain("Unlinked Writer");
				view.unmount();
			}),
		testTimeout,
	);
});
