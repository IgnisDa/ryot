import { expect } from "bun:test";

import { createRyotQuery, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { getByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred } from "effect";

import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { MediaCollectionsControl } from "./collections";

for (const kind of ["saved", "removed", "cancelled"] as const) {
	it.live(
		`opens the collection manager and refreshes the summary after ${kind}`,
		() =>
			Effect.gen(function* () {
				const release = yield* Deferred.make<void>();
				const requests: unknown[] = [];
				let added = true;
				const query = createRyotQuery(() =>
					Effect.sync(() => ({
						pageInfo: { hasMore: false },
						items: added ? [{ id: "collection-1" }] : [],
					})),
				);
				function View() {
					const result = useRyotQuery(query);
					return result.data === undefined ? null : (
						<MediaCollectionsControl entityId="media-1" collections={result.data} />
					);
				}
				const mounted = mountRyotClient(
					{
						addToCollection: (request) =>
							Effect.gen(function* () {
								requests.push(request);
								yield* Deferred.await(release);
								added = false;
								return { kind };
							}),
					},
					<View />,
				);
				try {
					yield* Effect.promise(() => mounted.advance(0));
					const button = getByRole(mounted.container, "button", { name: "1 collection" });
					clickRyotElement(button);
					yield* Effect.promise(() =>
						waitFor(() => expect(button.hasAttribute("disabled")).toBe(true)),
					);
					clickRyotElement(button);
					expect(requests).toEqual([{ entityId: "media-1" }]);
					yield* Deferred.succeed(release, undefined);
					yield* Effect.promise(() =>
						waitFor(() => expect(button.hasAttribute("disabled")).toBe(false)),
					);
					yield* Effect.promise(() => mounted.advance(250));
					expect(button.textContent).toBe(
						kind === "cancelled" ? "1 collection" : "Add to collection",
					);
				} finally {
					mounted.unmount();
				}
			}),
		testTimeout,
	);
}
