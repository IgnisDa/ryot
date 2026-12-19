import { describe, expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginRepository } from "./repository";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "./revision.test-support";
import type { SchemaDataImpact } from "./schema-evolution";

const owner = UserId.make("owner");
const occurredAt = new Date("2026-01-01T00:00:00.000Z");
const entity = { type: "entity", slug: "notes-entity" } as const;
const event = { type: "event", slug: "changed", entity: "notes-entity" } as const;

const nextManifest = (base: PluginManifest): PluginManifest => {
	const [notes] = base.entitySchemas;
	const kind = notes?.propertiesSchema.fields["kind"];
	assert(notes);
	assert(kind?.type === "enum");
	return {
		...base,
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
						kind: { ...kind, choices: { kind: "static", values: [{ value: "one" }] } },
						added: {
							type: "string",
							defaultValue: "added",
							description: "Added value",
							label: { key: "test.added" },
							validation: { required: true },
						},
						name: {
							type: "string",
							defaultValue: "u",
							label: { key: "test.name" },
							description: "Fixture name",
							validation: { maxLength: 1, required: true },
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
	const installed = yield* installRevisionPackage(plugin, owner);
	const other = yield* installRevisionPackage(revisionPackage("notes"), UserId.make("recipient"));
	yield* session.run((db) =>
		Effect.gen(function* () {
			const [first, second] = yield* db
				.insert(tables.entity)
				.values(
					(
						[
							["First", { name: "a", kind: "one" }],
							["Second", { name: "bb", kind: "two" }],
							["Third", { kind: "two" }],
						] as const
					).map(([name, properties]) => ({
						name,
						properties,
						userId: owner,
						entitySchemaSlug: "notes-entity",
						entitySchemaPluginId: installed.pluginId,
					})),
				)
				.returning({ id: tables.entity.id });
			assert(first && second);
			const [foreign] = yield* db
				.insert(tables.entity)
				.values({
					name: "Foreign",
					userId: UserId.make("recipient"),
					entitySchemaSlug: "notes-entity",
					entitySchemaPluginId: other.pluginId,
					properties: { name: "zz", kind: "two" },
				})
				.returning({ id: tables.entity.id });
			assert(foreign);
			yield* db
				.insert(tables.event)
				.values([
					...[{ value: "x" }, { value: "y" }, {}].map((properties) => ({
						occurredAt,
						properties,
						userId: owner,
						entityId: first.id,
						eventSchemaSlug: "changed",
						eventSchemaPluginId: installed.pluginId,
					})),
					{
						occurredAt,
						entityId: foreign.id,
						properties: { value: "z" },
						eventSchemaSlug: "changed",
						userId: UserId.make("recipient"),
						eventSchemaPluginId: other.pluginId,
					},
				]);
			yield* db
				.insert(tables.relationship)
				.values({
					userId: owner,
					sourceEntityId: first.id,
					targetEntityId: second.id,
					relationshipSchemaSlug: "notes-link",
					relationshipSchemaPluginId: installed.pluginId,
				});
			yield* db
				.insert(tables.notificationSubscription)
				.values({
					userId: owner,
					signalSchemaSlug: "notes.signal",
					signalSchemaPluginId: installed.pluginId,
				});
			yield* db
				.update(tables.pluginInstallation)
				.set({ userSettings: { theme: "light", density: "compact" } })
				.where(eq(tables.pluginInstallation.id, installed.installation.id));
		}),
	);
	return {
		pluginId: installed.pluginId,
		manifests: { base: plugin.manifest, next: nextManifest(plugin.manifest) },
	};
});

const impacts: ReadonlyArray<SchemaDataImpact> = [
	{ target: entity, kind: "type-removed" },
	{ target: event, kind: "type-removed" },
	{ kind: "type-removed", target: { slug: "notes-link", type: "relationship" } },
	{ kind: "type-removed", target: { type: "signal", slug: "notes.signal" } },
	{ target: entity, property: "name", kind: "property-removed" },
	{ target: entity, property: "kind", kind: "values-removed" },
	{ target: event, property: "value", kind: "values-removed" },
	{ target: entity, property: "name", kind: "values-removed" },
	{ target: entity, property: "name", kind: "default-backfilled" },
	{ target: entity, property: "added", kind: "default-backfilled" },
	{ target: entity, property: "missing", kind: "values-removed" },
	{ kind: "settings-dropped" },
];

describe("plugin data impact", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"counts the owner's rows each breaking change rewrites or deletes",
			() =>
				Effect.gen(function* () {
					const { pluginId, manifests } = yield* seed();
					const repository = yield* PluginRepository;
					expect(
						(yield* repository.countDataImpact(pluginId, impacts, manifests, 50_000)).counted,
					).toEqual<unknown>([
						{ count: 3, impact: { target: entity, kind: "type-removed" } },
						{ count: 3, impact: { target: event, kind: "type-removed" } },
						{ count: 1, impact: impacts[2] },
						{ count: 1, impact: impacts[3] },
						{ count: 2, impact: impacts[4] },
						{ count: 2, impact: impacts[5] },
						{ count: 2, impact: impacts[6] },
						{ count: 1, impact: impacts[7] },
						{ count: 2, impact: impacts[8] },
						{ count: 3, impact: impacts[9] },
						{ count: 2, impact: { kind: "settings-dropped" } },
					]);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"stops counting once the total passes the limit",
			() =>
				Effect.gen(function* () {
					const { pluginId, manifests } = yield* seed();
					const repository = yield* PluginRepository;
					expect(
						(yield* repository.countDataImpact(pluginId, impacts, manifests, 4)).counted,
					).toEqual<unknown>([
						{ count: 3, impact: impacts[0] },
						{ count: 2, impact: impacts[1] },
					]);
				}),
			testTimeout,
		);
	});
});
