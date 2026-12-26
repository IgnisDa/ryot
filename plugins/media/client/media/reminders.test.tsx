import { expect } from "bun:test";

import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred } from "effect";

import {
	decodeFlatSummary,
	fixtureSummaryRecipe,
} from "../../tests/client/flat-media/summary-fixture";
import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { MediaUserDataControl } from "./user-data";

it.live(
	"opens reminders from the menu and disables the item while the screen is pending",
	() =>
		Effect.gen(function* () {
			const release = yield* Deferred.make<void>();
			const requests: unknown[] = [];
			const mounted = mountRyotClient(
				{
					manageReminders: (request) =>
						Effect.gen(function* () {
							requests.push(request);
							yield* Deferred.await(release);
							return { kind: "cancelled" };
						}),
				},
				<MediaUserDataControl
					media={decodeFlatSummary(fixtureSummaryRecipe, { id: "media-1", schemaSlug: "movie" })}
				/>,
			);
			try {
				expect(queryByRole(mounted.container, "button", { name: "Reminders" })).toBeNull();
				const trigger = getByRole(mounted.container, "button", { name: "More actions" });
				clickRyotElement(trigger);
				clickRyotElement(getByRole(document.body, "menuitem", { name: "Reminders" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(queryByRole(document.body, "menu", { name: "More actions" })).toBeNull(),
					),
				);
				clickRyotElement(trigger);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							getByRole(document.body, "menuitem", { name: "Reminders" }).getAttribute(
								"aria-disabled",
							),
						).toBe("true"),
					),
				);
				expect(
					getByRole(document.body, "menuitem", { name: "Delete your data…" }).getAttribute(
						"aria-disabled",
					),
				).toBeNull();
				expect(requests).toEqual([{ entityId: "media-1" }]);
				yield* Deferred.succeed(release, undefined);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							getByRole(document.body, "menuitem", { name: "Reminders" }).getAttribute(
								"aria-disabled",
							),
						).toBeNull(),
					),
				);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

it.live(
	"keeps reminders available without library actions and reports a screen failure",
	() =>
		Effect.gen(function* () {
			const requests: unknown[] = [];
			const mounted = mountRyotClient(
				{
					manageReminders: (request) =>
						Effect.sync(() => requests.push(request)).pipe(
							Effect.andThen(Effect.fail(new RyotClientError({ reason: "transport" }))),
						),
				},
				<MediaUserDataControl
					media={decodeFlatSummary(fixtureSummaryRecipe, { id: "media-1", schemaSlug: "fixture" })}
				/>,
			);
			try {
				const trigger = getByRole(mounted.container, "button", { name: "More actions" });
				clickRyotElement(trigger);
				expect(queryByRole(document.body, "menuitem", { name: "Delete your data…" })).toBeNull();
				expect(
					queryByRole(document.body, "menuitem", { name: "Merge your data into…" }),
				).toBeNull();
				clickRyotElement(getByRole(document.body, "menuitem", { name: "Reminders" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(getByRole(mounted.container, "alert").textContent).toBe(
							"Couldn't open reminders. Try again.",
						),
					),
				);
				expect(requests).toEqual([{ entityId: "media-1" }]);
				clickRyotElement(trigger);
				expect(
					getByRole(document.body, "menuitem", { name: "Reminders" }).getAttribute("aria-disabled"),
				).toBeNull();
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);
