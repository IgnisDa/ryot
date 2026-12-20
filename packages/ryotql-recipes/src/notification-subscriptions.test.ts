import { describe, expect, it } from "bun:test";

import {
	notificationSubscriptionRecipe,
	notificationSubscriptionsRecipe,
} from "./notification-subscriptions";
import { bindRecipe, requireRowsQuery } from "./test-utils";

describe("notification subscription recipes", () => {
	it("orders subscriptions by signal and ID for stable cursor pages", () => {
		const query = requireRowsQuery(
			bindRecipe(notificationSubscriptionsRecipe, { limit: 7, after: "cursor" }).document.queries
				.notificationSubscriptions,
		);

		expect(query.from).toEqual({
			table: "notificationSubscription",
			alias: "notificationSubscription",
		});
		expect(query.output.pagination).toEqual({ limit: 7, after: "cursor" });
		expect(query.output.orderBy).toEqual([
			{
				direction: "asc",
				expr: { type: "column", field: "signalSchemaSlug", tableAlias: "notificationSubscription" },
			},
			{
				direction: "asc",
				expr: { field: "id", type: "column", tableAlias: "notificationSubscription" },
			},
		]);
	});

	it("prepares optional by-id detail with cardinality limit two", () => {
		const query = requireRowsQuery(
			bindRecipe(notificationSubscriptionRecipe, { id: "rule-1" }).document.queries
				.notificationSubscription,
		);

		expect(query.output.pagination).toEqual({ limit: 2 });
		expect(query.where).toMatchObject({ left: { field: "id" }, right: { value: "rule-1" } });
	});
});
