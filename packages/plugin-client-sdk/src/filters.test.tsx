import { afterEach, describe, expect } from "bun:test";

import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { FilterChips, FilterRules, type ViewFilter, type ViewFilterField } from "./filters";
import { disposePluginBridges, mountPluginPage, routeLocation } from "./testing";

describe("rating filters", () => {
	afterEach(disposePluginBridges);

	const fields: readonly ViewFilterField[] = [
		{ kind: "value", type: "rating", key: "userRating", label: "Your rating" },
	];

	it.live(
		"edits and summarizes stored ratings in the user's scale",
		() =>
			Effect.gen(function* () {
				const changes: unknown[] = [];
				const filter: ViewFilter = { value: 75, operator: "gte", field: "userRating" };
				mountPluginPage(
					() => (
						<>
							<FilterChips
								fields={fields}
								filter={filter}
								onOpen={() => undefined}
								onChange={() => undefined}
							/>
							<FilterRules
								fields={fields}
								filter={filter}
								compact={false}
								onChange={(next) => changes.push(next)}
							/>
						</>
					),
					{
						location: routeLocation("/"),
						userPreferences: { weekStart: 1, ratingScale: "ten", timeZone: TimeZone.make("UTC") },
						page: {
							settings: {},
							contributors: [],
							dataSources: null,
							route: { params: {} },
							view: { icon: "grid", name: "Browser" },
							renderer: { kind: "kernel", name: "Browser" },
							target: { kind: "saved-view", reference: { kind: "kernel", slug: "browser" } },
						},
					},
				);
				const input = yield* Effect.promise(() =>
					waitFor(() => screen.getByRole("spinbutton", { name: "Your rating value" })),
				);
				expect(input).toHaveProperty("value", "7.5");
				expect(input.getAttribute("max")).toBe("10");
				expect(screen.getByText("Your rating is at least 7.5")).toBeTruthy();
				fireEvent.change(input, { target: { value: "8" } });
				expect(changes.at(-1)).toEqual({ value: 80, operator: "gte", field: "userRating" });
			}),
		testTimeout,
	);
});

describe("filter entitlements", () => {
	afterEach(disposePluginBridges);

	const fields: readonly ViewFilterField[] = [
		{ key: "name", type: "text", kind: "value", label: "Name" },
		{ type: "date", kind: "value", key: "addedAt", label: "Date added" },
	];

	it.live(
		"limits free accounts to one rule without date operators",
		() =>
			Effect.gen(function* () {
				const filter: ViewFilter = { field: "name", value: "sample", operator: "contains" };
				mountPluginPage(
					() => (
						<FilterRules
							fields={fields}
							filter={filter}
							compact={false}
							onChange={() => undefined}
						/>
					),
					{
						entitlements: [],
						location: routeLocation("/"),
						userPreferences: { weekStart: 1, ratingScale: "ten", timeZone: TimeZone.make("UTC") },
						page: {
							settings: {},
							contributors: [],
							dataSources: null,
							route: { params: {} },
							view: { icon: "grid", name: "Browser" },
							renderer: { kind: "kernel", name: "Browser" },
							target: { kind: "saved-view", reference: { kind: "kernel", slug: "browser" } },
						},
					},
				);
				const add = yield* Effect.promise(() =>
					waitFor(() => screen.getByRole("combobox", { name: "Add filter: Add filter · Pro" })),
				);
				expect(add).toHaveProperty("disabled", true);
				fireEvent.click(screen.getByRole("combobox", { name: /^Filter 1 field: / }));
				const date = yield* Effect.promise(() =>
					screen.findByRole("option", { name: "Date added" }),
				);
				fireEvent.pointerDown(date, { pointerType: "mouse" });
				fireEvent.click(date);
				fireEvent.click(
					yield* Effect.promise(() =>
						waitFor(() => screen.getByRole("combobox", { name: "Filter 1 operator: isn't set" })),
					),
				);
				const after = yield* Effect.promise(() =>
					waitFor(() => screen.getByRole("option", { name: "is after · Pro" })),
				);
				expect(after.getAttribute("aria-disabled")).toBe("true");
			}),
		testTimeout,
	);
});
