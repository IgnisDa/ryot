import { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import { EntityId, SandboxProviderId, UserId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Duration, Schema } from "effect";

import { DomainLifecycleCommand } from "#modules/entities/write-context";
import { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { makeJobKind } from "#platform/jobs/queue";

export const TranslationRequestPayload = Schema.Struct({
	userId: UserId,
	entityId: EntityId,
	lane: ExecutionLane,
	language: Schema.String,
	externalId: Schema.String,
	executionId: Schema.String,
	providerId: SandboxProviderId,
	contentGeneration: Schema.Int,
	command: DomainLifecycleCommand,
	entitySchemaSlug: Schema.String,
	principal: ScriptExecutionPrincipal,
	entityScopeUserId: Schema.NullOr(UserId),
	entitySchemaPluginId: Schema.NullOr(Schema.String),
});

export type TranslationRequestPayload = typeof TranslationRequestPayload.Type;

export type TranslationExecution = {
	readonly name: string;
	readonly properties: Readonly<Record<string, JsonValue>>;
} & Pick<TranslationRequestPayload, "principal" | "contentGeneration" | "entityScopeUserId">;

export const translateEntityExecutionId = (
	input: Pick<TranslationRequestPayload, "userId" | "entityId" | "language" | "contentGeneration">,
) =>
	`translate-${sha256Hex(
		stableStringify([input.entityId, input.contentGeneration, input.userId, input.language]),
	)}`;

export const explicitTranslationExecutionId = (entityId: EntityId, language: string, key: string) =>
	`translate-${sha256Hex(stableStringify(["refresh", entityId, language, key]))}`;

export const EntityTranslationJob = makeJobKind("entity-translation", {
	maxAttempts: 3,
	concurrency: 8,
	backoff: Duration.seconds(5),
	payload: Schema.Struct({ requestId: Schema.String }),
});
