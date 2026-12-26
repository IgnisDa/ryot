import { expect } from "bun:test";

import { testPluginPackageId } from "@ryot-io/contract/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Result } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

layer(revisionDatabaseLayer)((test) => {
	test.effect(
		"qualifies external identities across nullable ownership and provenance",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					Effect.gen(function* () {
						yield* db
							.insert(tables.plugin)
							.values({
								status: "inactive",
								id: "schema-plugin",
								packageId: testPluginPackageId(),
							});
						yield* db
							.insert(tables.plugin)
							.values({
								status: "inactive",
								id: "provider-plugin",
								packageId: testPluginPackageId(),
							});
						yield* db
							.insert(tables.sandboxProvider)
							.values({
								id: "provider",
								slug: "provider",
								pluginId: "provider-plugin",
								rootEntitySchemaSlug: "item",
								information: { source: "fixture" },
								name: { key: "test.provider", namespace: "provider-plugin" },
							});
					}),
				);
				for (const [index, input] of [null, "owner", "recipient"]
					.flatMap((userId) =>
						[null, "provider"].flatMap((providerId) =>
							[null, "schema-plugin"].flatMap((entitySchemaPluginId) =>
								[null, "external"].map((externalId) => ({
									userId,
									providerId,
									externalId,
									entitySchemaPluginId,
								})),
							),
						),
					)
					.entries()) {
					const values = { ...input, name: "Item", entitySchemaSlug: "item" };
					yield* session.run((db) =>
						db.insert(tables.entity).values({ ...values, id: `first-${index}` }),
					);
					const duplicate = yield* Effect.result(
						session.transaction(
							session.run((db) =>
								db.insert(tables.entity).values({ ...values, id: `second-${index}` }),
							),
						),
					);
					const shouldBeUnique =
						input.externalId !== null && (input.userId === null || input.providerId !== null);
					expect(Result.isFailure(duplicate)).toBe(shouldBeUnique);
				}
			}),
		testTimeout,
	);
});
