import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { asc, eq, isNotNull } from "drizzle-orm";
import { Effect, Schema } from "effect";

import {
	installRevisionPackage,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import type { SchemaDataImpact } from "#modules/plugins/packages/schema-evolution";
import {
	command,
	relationshipChangeSetsLayer,
	userId,
} from "#modules/relationships/lifecycle.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { ChangeSetRejected } from "./authority";
import { kernelWriter } from "./changes";
import type { CommitResult } from "./receipts";
import { ChangeSets } from "./service";

class ActivationRefused extends Schema.TaggedError<
	ActivationRefused,
	{ readonly brand: unique symbol }
>()("ActivationRefused", {}) {}

/** The `index`th event's occurrence, so events read back in seeding order. */
const occurredAt = (index: number) => new Date(Date.UTC(2026, 0, 1) + index);
const entity = { type: "entity", slug: "notes-entity" } as const;
const event = { type: "event", slug: "changed", entity: "notes-entity" } as const;

/** The notes manifest after its breaking changes. */
const nextManifest = (base: PluginManifest): PluginManifest => {
	const [notes] = base.entitySchemas;
	const kind = notes?.propertiesSchema.fields["kind"];
	assert(notes && kind?.type === "enum");
	return {
		...base,
		signalSchemas: [],
		relationshipSchemas: [],
		userSettingsSchema: {
			fields: {
				theme: {
					type: "enum",
					description: "Theme",
					label: { key: "test.theme" },
					choices: { kind: "static", values: [{ value: "dark" }] },
				},
			},
		},
		entitySchemas: [
			{
				...notes,
				eventSchemas: [
					{
						slug: "changed",
						name: { key: "test.changed" },
						propertiesSchema: {
							fields: {
								value: { type: "number", description: "Value", label: { key: "test.value" } },
							},
						},
					},
				],
				propertiesSchema: {
					fields: {
						kind: {
							...kind,
							defaultValue: "one",
							validation: { required: true },
							choices: { kind: "static", values: [{ value: "one" }] },
						},
						added: {
							type: "string",
							defaultValue: "added",
							description: "Added value",
							label: { key: "test.added" },
							validation: { required: true },
						},
					},
				},
			},
		],
	};
};

const seed = Effect.fn(function* () {
	const session = yield* DatabaseSession;
	const plugin = revisionPackage("notes");
	const installed = yield* installRevisionPackage(plugin, userId);
	const other = yield* installRevisionPackage(revisionPackage("other"), userId);
	return yield* session.run((db) =>
		Effect.gen(function* () {
			const entities = yield* db
				.insert(tables.entity)
				.values([
					...(
						[
							["First", "notes-entity", { name: "a", kind: "one" }],
							["Second", "notes-entity", { name: "bb", kind: "two" }],
							["Third", "notes-entity", { kind: "two" }],
							["Elsewhere", "notes-other", {}],
						] as const
					).map(([name, entitySchemaSlug, properties]) => ({
						name,
						userId,
						properties,
						entitySchemaSlug,
						entitySchemaPluginId: installed.pluginId,
					})),
					{
						userId,
						name: "Foreign",
						entitySchemaSlug: "other-entity",
						entitySchemaPluginId: other.pluginId,
						properties: { name: "zz", kind: "two" },
					},
				])
				.returning({ id: tables.entity.id });
			const [first, second, , elsewhere, foreign] = entities;
			assert(first && second && elsewhere && foreign);
			const events = yield* db
				.insert(tables.event)
				.values(
					[
						{ slug: "changed", entityId: first.id, properties: { value: "x" } },
						{ slug: "changed", entityId: first.id, properties: { value: 5 } },
						{ properties: {}, slug: "changed", entityId: first.id },
						{ slug: "changed", entityId: elsewhere.id, properties: { value: "z" } },
						{ slug: "noted", properties: {}, entityId: first.id },
						{ slug: "noted", properties: {}, entityId: elsewhere.id },
					].map(({ slug, entityId, properties }, index) => ({
						userId,
						entityId,
						properties,
						eventSchemaSlug: slug,
						occurredAt: occurredAt(index),
						eventSchemaPluginId: installed.pluginId,
					})),
				)
				.returning({ id: tables.event.id });
			const noted = events[4];
			assert(noted);
			const [referrer] = yield* db
				.insert(tables.event)
				.values({
					userId,
					entityId: foreign.id,
					eventSchemaSlug: "changed",
					properties: { ref: noted.id },
					eventSchemaPluginId: other.pluginId,
					occurredAt: occurredAt(events.length),
				})
				.returning({ id: tables.event.id });
			assert(referrer);
			yield* db
				.insert(tables.eventReference)
				.values({ property: "ref", referencedEventId: noted.id, referencingEventId: referrer.id });
			yield* db
				.insert(tables.relationship)
				.values({
					userId,
					sourceEntityId: first.id,
					targetEntityId: second.id,
					relationshipSchemaSlug: "notes-link",
					relationshipSchemaPluginId: installed.pluginId,
				});
			yield* db
				.insert(tables.notificationSubscription)
				.values({
					userId,
					signalSchemaSlug: "notes.signal",
					signalSchemaPluginId: installed.pluginId,
				});
			yield* db
				.update(tables.pluginInstallation)
				.set({ userSettings: { theme: "dark", density: "compact" } })
				.where(eq(tables.pluginInstallation.id, installed.installation.id));
			return {
				base: plugin.manifest,
				pluginId: installed.pluginId,
				next: nextManifest(plugin.manifest),
			};
		}),
	);
});

const stored = Effect.fn(function* (pluginId: string) {
	const session = yield* DatabaseSession;
	return yield* session.run((db) =>
		Effect.all({
			triggers: db.select({ id: tables.automationTrigger.id }).from(tables.automationTrigger),
			references: db
				.select({ property: tables.eventReference.property })
				.from(tables.eventReference),
			relationships: db
				.select({ id: tables.relationship.id })
				.from(tables.relationship)
				.where(eq(tables.relationship.relationshipSchemaPluginId, pluginId)),
			settings: db
				.select({ settings: tables.pluginInstallation.userSettings })
				.from(tables.pluginInstallation)
				.where(eq(tables.pluginInstallation.pluginId, pluginId)),
			subscriptions: db
				.select({ id: tables.notificationSubscription.id })
				.from(tables.notificationSubscription)
				.where(eq(tables.notificationSubscription.signalSchemaPluginId, pluginId)),
			entities: db
				.select({ name: tables.entity.name, properties: tables.entity.properties })
				.from(tables.entity)
				.where(isNotNull(tables.entity.entitySchemaPluginId))
				.orderBy(asc(tables.entity.name)),
			events: db
				.select({
					revision: tables.event.revision,
					slug: tables.event.eventSchemaSlug,
					properties: tables.event.properties,
				})
				.from(tables.event)
				.orderBy(asc(tables.event.occurredAt)),
		}),
	);
});

const retire = Effect.fn(function* (
	pluginId: string,
	retirements: {
		readonly base: PluginManifest;
		readonly manifest: PluginManifest;
		readonly impacts: ReadonlyArray<SchemaDataImpact>;
	},
	written: (result: CommitResult) => Effect.Effect<void, ActivationRefused> = () => Effect.void,
) {
	const changes = yield* ChangeSets;
	return yield* changes.commit({ retirements }, command(yield* randomUuid), {
		writer: kernelWriter(userId, definitionOwner(pluginId)),
		precondition: { written, check: () => Effect.succeed(true) },
	});
});

layer(relationshipChangeSetsLayer())((test) => {
	test.effect(
		"retires every impact of the owner's rows, removing invalid values before backfilling",
		() =>
			Effect.gen(function* () {
				const { base, next, pluginId } = yield* seed();
				const impacts: ReadonlyArray<SchemaDataImpact> = [
					{ kind: "settings-dropped" },
					{ target: entity, property: "kind", kind: "default-backfilled" },
					{ target: entity, property: "added", kind: "default-backfilled" },
					{ target: entity, property: "kind", kind: "values-removed" },
					{ target: event, property: "value", kind: "values-removed" },
					{ target: entity, property: "name", kind: "property-removed" },
					{ kind: "type-removed", target: { type: "signal", slug: "notes.signal" } },
					{ kind: "type-removed", target: { slug: "notes-link", type: "relationship" } },
					{ kind: "type-removed", target: { ...event, slug: "noted" } },
				];
				const recorded: Array<CommitResult["retired"]> = [];
				const result = yield* retire(pluginId, { base, impacts, manifest: next }, (written) =>
					Effect.sync(() => {
						recorded.push(written.retired);
					}),
				);
				expect(result.retired).toEqual<unknown>([
					{ count: 1, impact: impacts[6] },
					{ count: 1, impact: impacts[7] },
					{ count: 1, impact: impacts[8] },
					{ count: 2, impact: impacts[5] },
					{ count: 2, impact: impacts[3] },
					{ count: 1, impact: impacts[4] },
					{ count: 2, impact: impacts[1] },
					{ count: 3, impact: impacts[2] },
					{ count: 1, impact: impacts[0] },
				]);
				expect(recorded).toEqual([result.retired]);
				expect(yield* stored(pluginId)).toEqual({
					triggers: [],
					references: [],
					subscriptions: [],
					relationships: [],
					settings: [{ settings: { theme: "dark" } }],
					entities: [
						{ properties: {}, name: "Elsewhere" },
						{ name: "First", properties: { kind: "one", added: "added" } },
						{ name: "Foreign", properties: { name: "zz", kind: "two" } },
						{ name: "Second", properties: { kind: "one", added: "added" } },
						{ name: "Third", properties: { kind: "one", added: "added" } },
					],
					events: [
						{ revision: 1, properties: {}, slug: "changed" },
						{ revision: 0, slug: "changed", properties: { value: 5 } },
						{ revision: 0, properties: {}, slug: "changed" },
						{ revision: 0, slug: "changed", properties: { value: "z" } },
						{ revision: 0, slug: "noted", properties: {} },
						{ revision: 1, properties: {}, slug: "changed" },
					],
				});
			}),
		testTimeout,
	);
});

layer(relationshipChangeSetsLayer())((test) => {
	test.effect(
		"deletes a removed entity schema's entities with their events and relationships only for a plugin owner whose written succeeds",
		() =>
			Effect.gen(function* () {
				const { base, next, pluginId } = yield* seed();
				const retirements = {
					base,
					manifest: next,
					impacts: [{ target: entity, kind: "type-removed" }] as const,
				};
				const before = yield* stored(pluginId);
				assertExitFails(
					yield* Effect.exit(
						Effect.flatMap(ChangeSets, (changes) =>
							Effect.flatMap(randomUuid, (id) =>
								changes.commit({ retirements }, command(id), { writer: kernelWriter(userId) }),
							),
						),
					),
					new ChangeSetRejected({
						part: "retirements",
						message: "Retirements require a plugin owner",
					}),
				);
				assertExitFails(
					yield* Effect.exit(
						retire(pluginId, retirements, () => Effect.fail(new ActivationRefused())),
					),
					new ActivationRefused(),
				);
				expect(yield* stored(pluginId)).toEqual(before);
				const result = yield* retire(pluginId, retirements);
				expect(result.retired).toEqual<unknown>([{ count: 3, impact: retirements.impacts[0] }]);
				const after = yield* stored(pluginId);
				expect({
					events: after.events,
					entities: after.entities,
					references: after.references,
					relationships: after.relationships,
				}).toEqual({
					references: [],
					relationships: [],
					entities: [
						{ properties: {}, name: "Elsewhere" },
						{ name: "Foreign", properties: { name: "zz", kind: "two" } },
					],
					events: [
						{ revision: 0, slug: "changed", properties: { value: "z" } },
						{ revision: 0, slug: "noted", properties: {} },
						{ revision: 1, properties: {}, slug: "changed" },
					],
				});
			}),
		testTimeout,
	);
});
