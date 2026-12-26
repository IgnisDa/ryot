import { EntityNotFound } from "@ryot-io/contract/modules/entities/schemas";
import {
	definitionOwner,
	type EntitySchemaReference,
} from "@ryot-io/contract/modules/plugins/references";
import type { UpsertGlobalRelationshipBody } from "@ryot-io/contract/modules/test-support/contract";
import {
	TestSupportBadRequest,
	type TestSupportTriggerPluginCronBody,
} from "@ryot-io/contract/modules/test-support/schemas";
import {
	AutomationExecutionId,
	type EntityId,
	type SandboxProviderId,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { generateId } from "better-auth";
import { Context, DateTime, Effect, Layer } from "effect";

import { AuthService } from "#modules/accounts/auth/service";
import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { kernelWriter } from "#modules/changes/changes";
import { savedEntity } from "#modules/changes/receipts";
import { ChangeSets } from "#modules/changes/service";
import { RelationshipSchemaReader } from "#modules/definitions/relationship-schemas";
import { EntitiesRepository } from "#modules/entities/repository";
import { PluginInstallationService } from "#modules/plugins/installations/service";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { PluginCronService } from "#modules/scheduler/plugin-cron";
import { DatabaseSession } from "#platform/db/session";

import { makeAutomationInspectionRepository } from "./automation-inspection-repository";
import { makeScriptJobs } from "./script-jobs";
import { makeSystemPlugins } from "./system-plugins";

type CreateGlobalEntityInput = {
	readonly name: string;
	readonly externalId?: string | undefined;
	readonly entitySchema: EntitySchemaReference;
	readonly properties: Record<string, unknown>;
	readonly level?: "base" | "full" | undefined;
	readonly populatedAt?: null | string | undefined;
	readonly providerId?: undefined | SandboxProviderId;
};

const parseDate = (value: string) => {
	const parsed = new Date(value);
	return !Number.isNaN(parsed.getTime())
		? Effect.succeed(parsed)
		: Effect.fail(
				new TestSupportBadRequest({
					reason: {
						code: "invalid-request",
						diagnostic: "populatedAt must be a valid ISO 8601 date",
					},
				}),
			);
};

const systemApiCommand = Effect.fnUntraced(function* (itemIdentity: string) {
	const executionId = AutomationExecutionId.make(generateId());
	return {
		...rootLifecycleCommand({
			executionId,
			itemIdentity,
			source: "api",
			lane: "interactive",
			accountUserId: null,
			initiator: { id: null, kind: "system" },
			occurredAt: IsoUtcString.make((yield* DateTime.nowAsDate).toISOString()),
		}),
		writeContext: null,
	};
});

export class TestSupportService extends Context.Service<TestSupportService>()(
	"@ryot-io/kernel-backend/modules/test-support/service/TestSupportService",
	{
		make: Effect.gen(function* () {
			const scriptJobs = yield* makeScriptJobs;
			const systemPlugins = yield* makeSystemPlugins;
			const automationInspection = yield* makeAutomationInspectionRepository;
			const auth = yield* AuthService;
			const session = yield* DatabaseSession;
			const entityRepository = yield* EntitiesRepository;
			const pluginCrons = yield* PluginCronService;
			const changeSets = yield* ChangeSets;
			const relationships = yield* RelationshipsRepository;
			const pluginInstallations = yield* PluginInstallationService;
			const relationshipSchemas = yield* RelationshipSchemaReader;
			const stampSeededRelatedLevel = (
				entityId: EntityId,
				populatedAt: Date | null,
				level: "base" | "full",
			) =>
				populatedAt === null || level === "base"
					? Effect.void
					: session
							.transaction(entityRepository.stampRelatedPopulated(entityId, populatedAt))
							.pipe(Effect.orDie);

			const createGlobalEntity = Effect.fn("TestSupportService.createGlobalEntity")(function* (
				input: CreateGlobalEntityInput,
			) {
				const command = yield* systemApiCommand("test-support:create-global-entity");
				const populatedAt =
					input.populatedAt === undefined || input.populatedAt === null
						? null
						: yield* parseDate(input.populatedAt);
				const created = yield* changeSets
					.commit(
						{
							entities: {
								creates: [
									{
										name: input.name,
										properties: input.properties,
										entitySchemaSlug: input.entitySchema.slug,
										populatedAt: populatedAt?.toISOString() ?? null,
										...(input.externalId === undefined ? {} : { externalId: input.externalId }),
										...(input.providerId === undefined
											? {}
											: { provider: { updateExisting: false, providerId: input.providerId } }),
									},
								],
							},
						},
						command,
						{ writer: kernelWriter(null, input.entitySchema.owner) },
					)
					.pipe(Effect.flatMap(savedEntity));
				if (input.populatedAt !== undefined) {
					yield* stampSeededRelatedLevel(created.id, populatedAt, input.level ?? "full");
				}
				return created;
			});

			const setEntityPopulatedAt = Effect.fn("TestSupportService.setEntityPopulatedAt")(function* (
				entityId: EntityId,
				populatedAt: null | string,
				level: "base" | "full",
			) {
				const entity = yield* entityRepository.getById(entityId);
				if (!entity) {
					return yield* new EntityNotFound({ reason: { entityId, code: "entity-not-found" } });
				}
				const populatedAtDate = populatedAt === null ? null : yield* parseDate(populatedAt);
				const updated = yield* changeSets
					.commit(
						{
							entities: {
								updates: [
									{
										name: entity.name,
										properties: entity.properties,
										entitySchemaSlug: entity.entitySchemaSlug,
										populatedAt: populatedAtDate?.toISOString() ?? null,
										target: {
											entityId,
											kind: "update",
											expected: {
												name: entity.name,
												updatedAt: entity.updatedAt,
												properties: entity.properties,
											},
										},
									},
								],
							},
						},
						yield* systemApiCommand(
							stableStringify(["test-support:set-entity-populated-at", entityId]),
						),
						{ writer: kernelWriter(null, definitionOwner(entity.entitySchemaPluginId)) },
					)
					.pipe(Effect.flatMap(savedEntity));
				yield* stampSeededRelatedLevel(entityId, populatedAtDate, level);
				return updated;
			});

			const upsertGlobalRelationship = Effect.fn("TestSupportService.upsertGlobalRelationship")(
				function* (input: UpsertGlobalRelationshipBody) {
					const schema = yield* relationshipSchemas.findByReference(input.relationshipSchema, null);
					if (!schema) {
						return yield* new TestSupportBadRequest({
							reason: { code: "invalid-request", diagnostic: "Relationship schema not found" },
						});
					}
					const identity = {
						scope: "global" as const,
						sourceEntityId: input.sourceEntityId,
						targetEntityId: input.targetEntityId,
						relationshipSchemaPluginId: schema.pluginId,
						relationshipSchemaSlug: input.relationshipSchema.slug,
					};
					const existing = yield* relationships.findRelationship(identity);
					const source = { kind: "existing" as const, entityId: input.sourceEntityId };
					yield* changeSets
						.commit(
							{
								globalRelationships: [
									{
										paging: { kind: "page" },
										relationshipSchemaSlug: input.relationshipSchema.slug,
										selector: { anchor: source, type: "anchored", direction: "outgoing" },
										relationships: [
											{
												source,
												properties: input.properties ?? {},
												target: { kind: "existing", entityId: input.targetEntityId },
											},
										],
									},
								],
							},
							yield* systemApiCommand(
								stableStringify([
									"test-support:upsert-global-relationship",
									input.relationshipSchema,
									input.sourceEntityId,
									input.targetEntityId,
								]),
							),
							{ writer: kernelWriter(null, input.relationshipSchema.owner) },
						)
						.pipe(
							Effect.mapError((error) =>
								error._tag === "DbError"
									? error
									: new TestSupportBadRequest({
											reason: { diagnostic: error._tag, code: "invalid-request" },
										}),
							),
						);
					const relationship = yield* relationships.findRelationship(identity);
					return relationship
						? { ...relationship, wasInserted: existing === null }
						: yield* new TestSupportBadRequest({
								reason: {
									code: "invalid-request",
									diagnostic: "Relationship mutation returned no relationship",
								},
							});
				},
			);

			const deleteGlobalEntities = Effect.fn("TestSupportService.deleteGlobalEntities")(function* (
				ids: readonly [EntityId, ...EntityId[]],
			) {
				const found = yield* Effect.forEach(ids, (entityId) => entityRepository.getById(entityId));
				const byPlugin = Map.groupBy(
					found.flatMap((entity) => (entity === null ? [] : [entity])),
					(entity) => entity.entitySchemaPluginId,
				);
				let deleted = 0;
				for (const [pluginId, entities] of byPlugin) {
					const committed = yield* changeSets.commit(
						{
							entities: {
								deletes: entities.map((entity) => ({
									entityId: entity.id,
									entitySchemaSlug: entity.entitySchemaSlug,
								})),
							},
						},
						yield* systemApiCommand(
							stableStringify(["test-support:delete-global-entities", pluginId]),
						),
						{ writer: kernelWriter(null, definitionOwner(pluginId)) },
					);
					deleted += committed.deleted.length;
				}
				return deleted;
			});

			const linkAuthAccount = Effect.fn("TestSupportService.linkAuthAccount")(function* (input: {
				userId: UserId;
				accountId: string;
				providerId: string;
			}) {
				const id = generateId();
				yield* auth.linkAuthAccount({ id, ...input });
				return { id };
			});

			const triggerPluginCron = (input: TestSupportTriggerPluginCronBody) =>
				pluginCrons.trigger(input.pluginId, input.cronSlug, `plugin-cron-manual-${generateId()}`);

			const reconcilePluginInstallations = Effect.gen(function* () {
				yield* pluginInstallations.reconcileSystemInstallations();
				yield* pluginInstallations.dispatchPendingInstallationLifecycle();
			});
			return {
				linkAuthAccount,
				triggerPluginCron,
				createGlobalEntity,
				setEntityPopulatedAt,
				deleteGlobalEntities,
				upsertGlobalRelationship,
				reconcilePluginInstallations,
				enqueueSandbox: scriptJobs.enqueue,
				getSandboxResult: scriptJobs.getResult,
				installSystemPlugin: systemPlugins.install,
				uninstallSystemPlugin: systemPlugins.uninstall,
				listAutomationTriggers: automationInspection.listTriggers,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
