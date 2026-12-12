import { EntitySchemaSlug, EventSchemaSlug } from "@ryot-io/contract/schema/brands";
import { column, document, eq, field, literal, rows, table } from "@ryot-io/ryotql";
import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { createEntity } from "~/fixtures/kernel/entities";
import { listEventsForEntity } from "~/fixtures/kernel/events";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { executeRyotQL, requireRows, requireRyotQLText } from "~/fixtures/kernel/ryotql";
import { installTestPlugin, testPluginEntitySchema } from "~/fixtures/kernel/test-plugin";
import { describe, expect, it } from "~/support/effect-test";

describe("Interactive folds", () => {
	it.live("keeps the source write and leaves its subject pending when the fold fails", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const installed = yield* installTestPlugin({
				client,
				script: {
					slug: "fold",
					kind: "fold",
					capabilities: [],
					name: "Failing fold",
					requiredPluginConfigKeys: [],
				},
				entitySchemas: [
					{
						...testPluginEntitySchema({ slug: "item" }),
						eventSchemas: [
							{
								slug: "entry",
								name: manifestText("Entry"),
								propertiesSchema: { fields: {} },
								projection: {
									propertiesSchema: {
										unknownKeys: "strict",
										fields: {
											score: { type: "number", description: "Score", label: manifestText("Score") },
										},
									},
								},
							},
						],
					},
				],
				source: `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineFold } from "@ryot-io/plugin-backend-sdk/folds";
export default defineFold({
  slug: "fold", name: "Failing fold", value: Schema.Null,
  events: [{ owner: { kind: "self" }, eventSchemaSlug: "entry" }],
  subjects: [{ owner: { kind: "self" }, entitySchemaSlug: "item", entityProperties: [] }],
  load: () => Effect.die("Cannot derive state"),
  replay: () => Effect.die("Cannot derive state"),
  update: () => Effect.die("Cannot derive state"),
});`,
			});
			const entity = yield* createEntity(client, {
				name: "Item",
				properties: {},
				entitySchema: {
					slug: EntitySchemaSlug.make("item"),
					owner: { kind: "plugin", pluginId: installed.pluginId },
				},
			});
			yield* client.call((c) =>
				c.events.create({
					payload: [
						{ properties: {}, entityId: entity.id, eventSchemaSlug: EventSchemaSlug.make("entry") },
					],
				}),
			);
			const [created] = yield* listEventsForEntity(client, entity.id, undefined, 10);
			expect(created?.eventSchemaSlug).toBe(EventSchemaSlug.make("entry"));
			const event = table("event", "event");
			const result = yield* executeRyotQL(client, {
				source: {
					kind: "inline",
					document: document({
						events: rows(event, {
							limit: 1,
							where: eq(column(event, "entityId"), literal(entity.id)),
							fields: [field("status", column(event, "projectionStatus"))],
						}),
					}),
				},
			});
			const [status] = requireRows(result.data.events, "events").items;
			expect(status && requireRyotQLText(status, "status")).toBe("pending");
		}),
	);
});
