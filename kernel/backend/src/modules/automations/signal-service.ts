import {
	badRequest,
	DbError,
	notFound,
	schemaValidationFailed,
	validationFailed,
} from "@ryot-io/contract/errors";
import { AutomationSignalPayload } from "@ryot-io/contract/modules/automations/lifecycle";
import {
	definitionKey,
	type SignalSchemaReference,
} from "@ryot-io/contract/modules/plugins/references";
import {
	type EntityId,
	RelationshipSchemaSlug,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { parseAppSchemaProperties } from "@ryot-io/contract/schema/property-values";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Context, Effect, Layer, Schema } from "effect";

import { ManagedAssetReferenceLocker } from "#lib/domain/managed-asset-writes";
import { lifecycleTrigger } from "#modules/automations/lifecycle/command";
import { LifecyclePlanner } from "#modules/automations/lifecycle/planning";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { DomainLifecycleCommand } from "#modules/entities/write-context";
import { PluginIngestionFence } from "#modules/plugins/packages/ingestion-fence";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { principalDefinitionReadContext } from "#modules/scripts/authorization/principal";
import { DatabaseSession } from "#platform/db/session";
import type { WriteTransaction } from "#platform/db/write-transaction";

import { AutomationsRepository } from "./repository";
import { AutomationTriggerRepository } from "./trigger-repository";

export type EmitSignalInput = {
	properties: unknown;
	subjectEntityId?: EntityId;
	command: DomainLifecycleCommand;
	reference: SignalSchemaReference;
	principal: { kind: "system" } | { kind: "user"; userId: UserId };
};

export class SignalEmissionService extends Context.Service<SignalEmissionService>()(
	"@ryot-io/kernel-backend/modules/automations/signal-service/SignalEmissionService",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const assetReferences = yield* ManagedAssetReferenceLocker.make;
			const planner = yield* LifecyclePlanner;
			const triggers = yield* AutomationTriggerRepository;
			const fence = yield* PluginIngestionFence;
			const entities = yield* EntitiesRepository;
			const relationships = yield* RelationshipsRepository;
			const definitions = yield* DefinitionRepository;
			const subscriptions = yield* AutomationsRepository.make;

			const planSignal = Effect.fn("SignalEmissionService.planSignal")(function* (
				input: EmitSignalInput,
				transaction: WriteTransaction,
			) {
				yield* session.requireTransaction.pipe(
					Effect.mapError(() => new DbError({ message: "Signal planning requires a transaction" })),
				);
				const command = yield* Schema.decodeEffect(DomainLifecycleCommand)(input.command).pipe(
					Effect.mapError(() =>
						badRequest(kernelMessage("error.automations.invalid-lifecycle-command")),
					),
				);
				const actorUserId = input.principal.kind === "user" ? input.principal.userId : null;
				const writeContext = command.writeContext;
				const pinnedPlugin = writeContext?.pluginRevision;
				if (
					pinnedPlugin &&
					(input.reference.owner.kind !== "plugin" ||
						input.reference.owner.pluginId !== pinnedPlugin.id)
				) {
					return yield* badRequest(kernelMessage("error.automations.signal-owner-mismatch"));
				}
				const definitionContext = writeContext
					? principalDefinitionReadContext(writeContext)
					: undefined;
				yield* fence.lockShared(actorUserId === null ? [] : [actorUserId], transaction);
				const snapshot = definitionContext
					? yield* definitions.getSnapshotForContext(definitionContext, actorUserId)
					: null;
				const schema = snapshot
					? snapshot.signalSchemas[
							definitionKey("signal", input.reference.owner, input.reference.slug)
						]
					: yield* actorUserId === null
							? definitions.findGlobalSignalSchema(input.reference)
							: definitions.findUserSignalSchema(actorUserId, input.reference);
				if (!schema) {
					return yield* notFound(kernelMessage("error.automations.signal-schema-not-found"));
				}
				const properties = yield* parseAppSchemaProperties({
					kind: "Signal",
					properties: input.properties,
					propertiesSchema: schema.propertiesSchema,
				}).pipe(
					Effect.mapError((error) =>
						validationFailed(
							error.issues.map(({ path }) => ({
								issue: "invalid-value",
								path: ["properties", ...path],
							})),
						),
					),
				);
				yield* assetReferences.lock([
					{ properties, ownerUserId: actorUserId, propertiesSchema: schema.propertiesSchema },
				]);
				const normalized = yield* Schema.decodeUnknownEffect(AutomationSignalPayload)({
					properties,
					actorUserId,
					operation: "emit",
					category: "signal",
					resource: "signal",
					signalSchemaPluginId: schema.pluginId,
					signalSchemaSlug: input.reference.slug,
					...(input.subjectEntityId === undefined
						? {}
						: { subjectEntityId: input.subjectEntityId }),
				}).pipe(Effect.mapError((error) => schemaValidationFailed(error.issue)));
				const trigger = yield* lifecycleTrigger(command, actorUserId, normalized);
				const existing = yield* triggers.findById(trigger.id);
				let recipients: ReadonlyArray<UserId> = [];
				if (!existing) {
					if (schema.audiencePolicy.kind === "actor" && actorUserId === null) {
						return yield* badRequest(
							kernelMessage("error.automations.actor-audience-requires-user"),
						);
					}
					if (input.subjectEntityId) {
						const subject = yield* actorUserId === null
							? entities.findGlobalEntityById(input.subjectEntityId)
							: entities.getEntityScopeForUser({
									userId: actorUserId,
									entityId: input.subjectEntityId,
								});
						if (!subject) {
							return yield* notFound(kernelMessage("error.entities.not-found"));
						}
						if (pinnedPlugin && subject.entitySchemaPluginId !== pinnedPlugin.id) {
							return yield* badRequest(
								kernelMessage("error.automations.signal-subject-owner-mismatch"),
							);
						}
					}
					const policy = schema.audiencePolicy;
					if (policy.kind === "related_users") {
						if (!input.subjectEntityId) {
							return yield* badRequest(
								kernelMessage("error.automations.related-users-audience-requires-subject"),
							);
						}
						const relationshipSchemaKey = definitionKey(
							"relationship",
							input.reference.owner,
							policy.relationshipSchemaSlug,
						);
						let relationshipSchema;
						if (snapshot) {
							relationshipSchema = snapshot.relationshipSchemas[relationshipSchemaKey];
						} else if (actorUserId === null) {
							const schemas = yield* definitions.findGlobalRelationshipSchemas([
								{ owner: input.reference.owner, slug: policy.relationshipSchemaSlug },
							]);
							relationshipSchema = schemas[relationshipSchemaKey];
						} else {
							const schemas = yield* definitions.findUserRelationshipSchemas(actorUserId, [
								{ owner: input.reference.owner, slug: policy.relationshipSchemaSlug },
							]);
							relationshipSchema = schemas[relationshipSchemaKey];
						}
						if (!relationshipSchema) {
							return yield* badRequest(
								kernelMessage("error.automations.signal-audience-schema-not-found"),
							);
						}
						recipients = yield* relationships.listEnabledOwnersForSubject({
							subjectSide: policy.subjectSide,
							subjectEntityId: input.subjectEntityId,
							relationshipSchemaPluginId: relationshipSchema.pluginId,
							relationshipSchemaSlug: RelationshipSchemaSlug.make(policy.relationshipSchemaSlug),
						});
					}
				}
				const plan = yield* planner.plan({ trigger, recipients, transaction });
				if (plan.trigger === null) {
					return yield* new DbError({ message: "Signal planning did not retain its trigger" });
				}
				return plan;
			});
			/** Retires one plugin signal schema: deletes every user's subscriptions to it. */
			const retireSchema = Effect.fn("SignalEmissionService.retireSchema")(function* (target: {
				readonly slug: string;
				readonly pluginId: string;
			}) {
				yield* session.requireTransaction.pipe(
					Effect.mapError(
						() => new DbError({ message: "Signal retirements require an active transaction" }),
					),
				);
				return yield* subscriptions.deleteSignalSchemaSubscriptions(target);
			});

			return { planSignal, retireSchema };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
