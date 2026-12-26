import { expect } from "bun:test";

import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { UserId } from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { DateTime, Effect } from "effect";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { historyRepository } from "./history-repository";

const owner = UserId.make("owner");

const tracker: TrackerDefinition = {
	id: "log",
	revision: 1,
	name: "Log",
	retired: false,
	hintFieldId: null,
	entryName: "Check",
	itemName: "Subject",
	itemTypeId: "subject",
	fields: [
		{ id: "note", options: [], kind: "text", name: "Note", maximum: null, retired: false },
		{ id: "shots", options: [], name: "Shots", maximum: null, kind: "photos", retired: false },
	],
};

/** An event on a plugin's item, which is part of another one, and an entry in the owner's tracker. */
const recordHistory = Effect.fn(function* () {
	const session = yield* DatabaseSession;
	const [clock] = yield* session.run((db) =>
		db.execute<{ now: string }>(
			sql`select to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as now`,
			"objects",
		),
	);
	assert(clock);
	const at = DateTime.toDateUtc(DateTime.makeUnsafe(clock.now));
	const plugin = revisionPackage("sample");
	const [entitySchema] = plugin.manifest.entitySchemas;
	assert(entitySchema);
	const { pluginId } = yield* installRevisionPackage({
		...plugin,
		manifest: {
			...plugin.manifest,
			entitySchemas: [
				{
					...entitySchema,
					eventSchemas: [
						{
							slug: "checked",
							name: { key: "test.checked" },
							propertiesSchema: { fields: {} },
							history: {
								role: "completion",
								calendarDate: "day",
								importedBy: "source",
								totalName: { key: "test.total" },
								sentences: [
									{
										text: { key: "test.sentence" },
										params: {
											unit: { entity: "scale.unit" },
											group: { partOf: ["sample-link"] },
											amount: { event: "reading.amount" },
										},
									},
								],
							},
						},
					],
				},
			],
		},
	});
	const entity = {
		userId: owner,
		entitySchemaPluginId: pluginId,
		entitySchemaSlug: entitySchema.slug,
	};
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db.insert(tables.entity).values([
				{ ...entity, id: "parent", name: "Parent", properties: {} },
				{ ...entity, id: "item", name: "Item", properties: { scale: { unit: "kg" } } },
			]);
			yield* db
				.insert(tables.relationship)
				.values({
					id: "link",
					userId: owner,
					properties: {},
					targetEntityId: "item",
					sourceEntityId: "parent",
					relationshipSchemaPluginId: pluginId,
					relationshipSchemaSlug: "sample-link",
				});
			yield* db
				.insert(tables.event)
				.values({
					id: "event",
					userId: owner,
					occurredAt: at,
					entityId: "item",
					eventSchemaSlug: "checked",
					eventSchemaPluginId: pluginId,
					properties: { source: "file", reading: { amount: 4 } },
				});
			yield* db.insert(tables.personalType).values({ userId: owner, id: tracker.itemTypeId });
			yield* db
				.insert(tables.personalTracker)
				.values({
					userId: owner,
					id: tracker.id,
					definition: tracker,
					itemTypeId: tracker.itemTypeId,
				});
			yield* db
				.insert(tables.personalItem)
				.values({
					id: "own",
					revision: 1,
					name: "Own",
					userId: owner,
					itemTypeId: tracker.itemTypeId,
				});
			yield* db
				.insert(tables.personalEntry)
				.values({
					id: "entry",
					revision: 1,
					createdAt: at,
					userId: owner,
					itemId: "own",
					occurredAt: at,
					trackerId: tracker.id,
					localDate: "2026-02-03",
					itemTypeId: tracker.itemTypeId,
					answers: { note: "Fine", shots: { ids: ["shot"], kind: "photos" } },
				});
		}),
	);
	return { pluginId, occurredAt: clock.now };
});

layer(revisionDatabaseLayer)((test) => {
	test.effect(
		"lists events with their sentence's nested properties beside personal entries",
		() =>
			Effect.gen(function* () {
				const history = historyRepository(yield* DatabaseSession);
				const { pluginId, occurredAt } = yield* recordHistory();
				const entry = {
					occurredAt,
					title: "Own",
					key: "t:entry",
					label: "Check",
					dateOnly: false,
					photoIds: ["shot"],
					localDate: "2026-02-03",
					source: "personal" as const,
					href: "/trackers/log?entry=entry",
					details: [{ value: "Fine", label: "Note" }],
				};
				const event = {
					occurredAt,
					details: [],
					title: "Item",
					key: "e:event",
					dateOnly: false,
					href: "/e/item",
					photoIds: undefined,
					localDate: undefined,
					source: "imported" as const,
					label: {
						namespace: pluginId,
						key: "test.sentence",
						params: { amount: 4, unit: "kg", group: "Parent" },
					},
				};
				expect(yield* history.history(owner, {})).toEqual({
					nextCursor: null,
					entries: [entry, event],
				});
				const { recent, totals } = yield* history.journalMoments(
					owner,
					new Map([[`t:${tracker.id}`, "Checks"]]),
					[tracker.id],
					UTC,
				);
				expect(recent).toEqual([
					{ row: entry, icon: "list", itemIds: [null] },
					{ icon: "box", itemIds: ["item"], row: { ...event, localDate: occurredAt.slice(0, 10) } },
				]);
				expect(totals).toEqual([{ count: 1, label: { key: "test.total", namespace: pluginId } }]);
			}),
		testTimeout,
	);
});
