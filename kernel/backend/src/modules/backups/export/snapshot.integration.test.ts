import { expect } from "bun:test";

import { BackupRunId, UserId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { BackupStaging } from "#modules/backups/staging";
import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import { user } from "#schema/tables/auth";
import * as tables from "#schema/tables/combined";

import { BackupExportRepository, type BackupPropertyReferenceDeclaration } from "./repository";
import { eventEntityReferencePaths } from "./snapshot";

const eventPagesTimestamp = new Date("2026-08-24T12:00:00.000Z");
const eventEntityReferenceSchema: PropertySchema = {
	fields: {
		target: {
			type: "string",
			label: "Target",
			reference: { kind: "entity-id" },
			description: "Top-level reference",
		},
		matrix: {
			type: "array",
			label: "Groups",
			description: "Nested reference arrays",
			items: {
				type: "array",
				label: "Group",
				description: "Reference group",
				items: {
					type: "string",
					label: "Reference",
					description: "Retained entity",
					reference: { kind: "entity-id" },
				},
			},
		},
		details: {
			type: "object",
			label: "Details",
			description: "Nested event details",
			properties: {
				note: { label: "Note", type: "string", description: "Ordinary text" },
				items: {
					type: "array",
					label: "Items",
					description: "Nested references",
					items: {
						label: "Item",
						type: "object",
						description: "Nested reference",
						properties: {
							"target.id": {
								type: "string",
								label: "Target",
								description: "Entity reference",
								reference: { kind: "entity-id" },
							},
						},
					},
				},
			},
		},
	},
};

layer(
	Layer.mergeAll(BackupExportRepository.layer, BackupStaging.layer).pipe(
		Layer.provideMerge(revisionDatabaseLayer),
	),
)((test) => {
	test.effect(
		"stages nested event entity references within the exact account and schema owners",
		() =>
			Effect.gen(function* () {
				const fixtureNamespace = yield* randomUuid;
				const fixtureId = (name: string) => `${fixtureNamespace}-${name}`;
				const ownerId = UserId.make(fixtureId("owner"));
				const recipientId = UserId.make(fixtureId("recipient"));
				const session = yield* DatabaseSession;
				const repository = yield* BackupExportRepository;
				const staging = yield* BackupStaging;
				const runId = BackupRunId.make(fixtureId("run"));
				const schemaOwnerA = fixtureId("schema-owner-a");
				const schemaOwnerB = fixtureId("schema-owner-b");
				const sourceA = fixtureId("event-source-a");
				const sourceB = fixtureId("event-source-b");
				const recipientSource = fixtureId("event-source-recipient");
				const kernelSource = fixtureId("event-source-kernel");
				const targetRoot = fixtureId("target-root");
				const targetMatrix = fixtureId("target-matrix");
				const targetNested = fixtureId("target-nested");
				const targetKernel = fixtureId("target-kernel");
				const targetOrdinary = fixtureId("target-ordinary");
				const targetOtherSchemaOwner = fixtureId("target-other-schema-owner");
				const targetOtherEventOwner = fixtureId("target-other-event-owner");
				const targetOtherAccount = fixtureId("target-other-account");
				const targetUserOwned = fixtureId("target-user-owned");
				const paths = eventEntityReferencePaths(eventEntityReferenceSchema);
				yield* session.run((db) =>
					db.insert(user).values([
						{ id: ownerId, name: "Backup export owner", email: `${ownerId}@example.test` },
						{
							id: recipientId,
							name: "Backup export recipient",
							email: `${recipientId}@example.test`,
						},
					]),
				);
				yield* session.run((db) =>
					db
						.insert(tables.backupRun)
						.values({ id: runId, kind: "export", userId: ownerId, status: "completed" }),
				);
				yield* staging.begin(runId);
				yield* session.run((db) =>
					db.insert(tables.plugin).values([
						{ id: schemaOwnerA, status: "inactive", packageId: testPluginPackageId() },
						{ id: schemaOwnerB, status: "inactive", packageId: testPluginPackageId() },
					]),
				);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values([
							{
								id: sourceA,
								userId: ownerId,
								name: "Source A",
								entitySchemaSlug: "record",
								entitySchemaPluginId: schemaOwnerA,
							},
							{
								id: sourceB,
								userId: ownerId,
								name: "Source B",
								entitySchemaSlug: "record",
								entitySchemaPluginId: schemaOwnerB,
							},
							{
								userId: recipientId,
								id: recipientSource,
								name: "Recipient source",
								entitySchemaSlug: "record",
								entitySchemaPluginId: schemaOwnerA,
							},
							{
								userId: ownerId,
								id: kernelSource,
								name: "Kernel source",
								entitySchemaSlug: "record",
							},
							...[
								targetRoot,
								targetMatrix,
								targetNested,
								targetKernel,
								targetOrdinary,
								targetOtherSchemaOwner,
								targetOtherEventOwner,
								targetOtherAccount,
							].map((id) => ({ id, name: id, entitySchemaSlug: "target" })),
							{
								userId: ownerId,
								name: "User target",
								id: targetUserOwned,
								entitySchemaSlug: "target",
							},
						]),
				);
				const properties = {
					target: targetRoot,
					matrix: [[], [targetMatrix, targetMatrix]],
					details: {
						note: targetOrdinary,
						items: [
							{},
							{ "target.id": targetNested },
							{ "target.id": targetNested },
							{ "target.id": targetUserOwned },
						],
					},
				};
				yield* session.run((db) =>
					db.insert(tables.event).values([
						{
							properties,
							userId: ownerId,
							entityId: sourceA,
							eventSchemaSlug: "evidence",
							occurredAt: eventPagesTimestamp,
							eventSchemaPluginId: schemaOwnerA,
							id: fixtureId("event-owner-match"),
						},
						{
							userId: ownerId,
							entityId: sourceB,
							eventSchemaSlug: "evidence",
							occurredAt: eventPagesTimestamp,
							eventSchemaPluginId: schemaOwnerA,
							id: fixtureId("event-other-schema-owner"),
							properties: { details: { items: [{ "target.id": targetOtherSchemaOwner }] } },
						},
						{
							userId: ownerId,
							entityId: sourceA,
							eventSchemaSlug: "evidence",
							occurredAt: eventPagesTimestamp,
							eventSchemaPluginId: schemaOwnerB,
							id: fixtureId("event-other-event-owner"),
							properties: { details: { items: [{ "target.id": targetOtherEventOwner }] } },
						},
						{
							userId: ownerId,
							entityId: kernelSource,
							eventSchemaSlug: "evidence",
							occurredAt: eventPagesTimestamp,
							properties: { target: targetKernel },
							id: fixtureId("event-kernel-owner-match"),
						},
						{
							userId: recipientId,
							entityId: recipientSource,
							eventSchemaSlug: "evidence",
							occurredAt: eventPagesTimestamp,
							eventSchemaPluginId: schemaOwnerA,
							id: fixtureId("event-other-account"),
							properties: { details: { items: [{ "target.id": targetOtherAccount }] } },
						},
					]),
				);

				const declarations: BackupPropertyReferenceDeclaration[] = [
					{
						paths,
						kind: "event",
						slug: "evidence",
						pluginId: schemaOwnerA,
						entitySchemaSlug: "record",
						entitySchemaPluginId: schemaOwnerA,
					},
					{
						paths,
						kind: "event",
						pluginId: null,
						slug: "evidence",
						entitySchemaSlug: "record",
						entitySchemaPluginId: null,
					},
				];
				yield* repository.discoverDependencies(runId, ownerId, declarations);
				expect(
					(yield* staging.listRecords(runId, "entity-dependencies.ndjson")).map(({ id }) => id),
				).toEqual([targetKernel, targetMatrix, targetNested, targetRoot].sort());
			}),
		testTimeout,
	);
});
