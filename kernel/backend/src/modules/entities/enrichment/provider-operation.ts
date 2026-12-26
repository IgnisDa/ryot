import { SandboxRunError, toSandboxRunError } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import type { EnrichmentOperation } from "@ryot-io/contract/modules/entities/schemas";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import {
	AutomationExecutionId,
	EntityId,
	SandboxProviderId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { sandboxContextError } from "@ryot-io/sandbox/protocol/limits";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { and, eq } from "drizzle-orm";
import { DateTime, Effect, Schema } from "effect";

import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { selectProviderInputProperties } from "#modules/entities/provider-inputs";
import { entityVisibleToUserClause } from "#modules/entities/repository-support";
import { DomainLifecycleCommand, DomainWriteChecks } from "#modules/entities/write-context";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { DatabaseSession } from "#platform/db/session";
import { WriteTransaction } from "#platform/db/write-transaction";
import { JobQueue, LANE_PRIORITY } from "#platform/jobs/queue";
import { entity as entityTable } from "#schema/tables/entities";

import type { EnrichmentRequestInput } from "./repository";
import type { EnrichmentJobKind } from "./request-job";
import { EnrichmentRequests } from "./requests";

/** Work one provider script does for one populated entity, from inputs the script declares per schema. */
export type ProviderOperation = {
	readonly label: string;
	readonly job: EnrichmentJobKind;
	readonly inputs: "assetInputs" | "translationInputs";
	readonly name: Exclude<EnrichmentOperation, "population">;
	readonly generation: "assetGeneration" | "contentGeneration";
	readonly script: "resolveUserAssetScript" | "resolveUserTranslateScript";
};

export const ProviderOperationPayload = Schema.Struct({
	userId: UserId,
	entityId: EntityId,
	externalId: Schema.String,
	executionId: Schema.String,
	sourceGeneration: Schema.Int,
	providerId: SandboxProviderId,
	command: DomainLifecycleCommand,
	entitySchemaSlug: Schema.String,
	principal: ScriptExecutionPrincipal,
	entitySchemaPluginId: Schema.String,
	language: Schema.NullOr(Schema.String),
	entityScopeUserId: Schema.NullOr(UserId),
});

export type ProviderOperationPayload = typeof ProviderOperationPayload.Type;

export type ProviderOperationExecution = {
	readonly name: string;
	readonly properties: Readonly<Record<string, JsonValue>>;
};

export type ProviderOperationRequest = Pick<
	ProviderOperationPayload,
	"userId" | "entityId" | "language" | "externalId" | "providerId" | "entitySchemaSlug"
> & {
	readonly retryOf?: string;
	readonly inputHash?: string;
	readonly lane: ExecutionLane;
	/** Names explicit work, which runs even when earlier work for the same source settled. */
	readonly refreshKey?: string;
	readonly entitySchemaPluginId: null | string;
};

type StoredEntity = typeof entityTable.$inferSelect;

const executionIdOf = (
	operation: ProviderOperation,
	identity: ReadonlyArray<null | number | string>,
) => `${operation.name}-${sha256Hex(stableStringify(identity))}`;

/** The one automatic request a user makes for an entity's source generation. */
export const sourceExecutionId = (
	operation: ProviderOperation,
	input: Pick<ProviderOperationPayload, "userId" | "entityId" | "language" | "sourceGeneration">,
) =>
	executionIdOf(operation, [input.entityId, input.sourceGeneration, input.userId, input.language]);

export const explicitExecutionId = (
	operation: ProviderOperation,
	input: Pick<ProviderOperationPayload, "entityId" | "language">,
	key: string,
) => executionIdOf(operation, ["refresh", input.entityId, input.language, key]);

const matchesTarget = (
	entity: StoredEntity,
	target: Pick<
		ProviderOperationRequest,
		"externalId" | "providerId" | "entitySchemaSlug" | "entitySchemaPluginId"
	>,
) =>
	entity.providerId === target.providerId &&
	entity.externalId === target.externalId &&
	entity.entitySchemaSlug === target.entitySchemaSlug &&
	entity.entitySchemaPluginId === target.entitySchemaPluginId;

const scopeOf = (entity: StoredEntity) =>
	entity.userId === null ? null : UserId.make(entity.userId);

const invalid = (message: string) => new SandboxRunError({ message, kind: "invalid-input" });

export const makeProviderOperation = Effect.fnUntraced(function* (operation: ProviderOperation) {
	const { job, label, inputs, generation } = operation;
	const jobs = yield* JobQueue;
	const session = yield* DatabaseSession;
	const checks = yield* DomainWriteChecks;
	const requests = yield* EnrichmentRequests;
	const runtime = yield* PluginRuntimeResolver;
	const sandbox = yield* ScriptExecutionService;

	const findEntity = Effect.fnUntraced(function* (
		input: Pick<ProviderOperationPayload, "userId" | "entityId">,
		lock = false,
	) {
		const [row] = yield* session.run((db) => {
			const query = db
				.select()
				.from(entityTable)
				.where(and(eq(entityTable.id, input.entityId), entityVisibleToUserClause(input.userId)))
				.limit(1);
			return lock ? query.for("update") : query;
		});
		return row ?? null;
	});
	const lockTarget = (input: Pick<ProviderOperationPayload, "entityId" | "language">) =>
		requests.lockTarget(`${operation.name}:${input.entityId}:${input.language ?? ""}`);

	/** Queues the work and reports whether this call did, rather than earlier or joined work. */
	const request = Effect.fn("ProviderOperation.request")(
		function* (input: ProviderOperationRequest) {
			const entity = yield* findEntity(input);
			const pluginId = input.entitySchemaPluginId;
			if (!entity || !matchesTarget(entity, input) || pluginId === null) {
				return yield* invalid(`${label} entity identity is unavailable`);
			}
			const refreshKey = input.refreshKey ?? input.retryOf;
			const target = {
				userId: input.userId,
				entityId: input.entityId,
				language: input.language,
				externalId: input.externalId,
				providerId: input.providerId,
				sourceGeneration: entity[generation],
				entitySchemaSlug: input.entitySchemaSlug,
			};
			const executionId =
				refreshKey === undefined
					? sourceExecutionId(operation, target)
					: explicitExecutionId(operation, input, refreshKey);
			const priority = LANE_PRIORITY[input.lane];
			const existing = yield* requests.get(executionId);
			if (existing !== null) {
				yield* jobs.expedite(job, existing.joinedTo ?? executionId, priority);
				return false;
			}
			const requestInput: Omit<EnrichmentRequestInput, "payload"> = {
				pluginId,
				level: null,
				id: executionId,
				requester: input.userId,
				entityId: input.entityId,
				language: input.language,
				operation: operation.name,
				inputHash: input.inputHash,
				providerId: input.providerId,
				externalId: input.externalId,
				scopeUserId: scopeOf(entity),
				entitySchemaSlug: input.entitySchemaSlug,
				sourceGeneration: target.sourceGeneration,
				...(input.retryOf === undefined ? {} : { retryOf: input.retryOf }),
			};
			const recordAdmissionFailure = Effect.fnUntraced(function* (error: SandboxRunError) {
				if (input.refreshKey === undefined) {
					return yield* error;
				}
				const failed = yield* session.transaction(
					Effect.gen(function* () {
						yield* session.acquireUserWriteLock(input.userId);
						yield* lockTarget(input);
						return yield* requests.ensure({ ...requestInput, payload: {} });
					}),
				);
				yield* requests.update(failed.id, { state: "failed", failureKind: error.kind });
				return false;
			});
			const script = yield* runtime[operation.script](input.userId, input.providerId).pipe(
				Effect.catchTag("UnsupportedProviderOperationError", (error) =>
					input.refreshKey !== undefined && error.reason === "unsupported_operation"
						? Effect.succeed(null)
						: Effect.fail(error),
				),
				Effect.mapError((error) => toSandboxRunError(error, "invalid-input")),
				Effect.catchTag("SandboxRunError", (error) =>
					recordAdmissionFailure(error).pipe(Effect.as(null)),
				),
			);
			if (
				script === null ||
				(input.refreshKey !== undefined &&
					script.metadata[inputs]?.[input.entitySchemaSlug] === undefined)
			) {
				return false;
			}
			const command = {
				...rootLifecycleCommand({
					source: "api",
					lane: input.lane,
					itemIdentity: executionId,
					accountUserId: input.userId,
					initiator: { kind: "user", id: input.userId },
					executionId: AutomationExecutionId.make(executionId),
					occurredAt: IsoUtcString.make((yield* DateTime.nowAsDate).toISOString()),
				}),
				writeContext: null,
			};
			const duplicate = invalid(`${label} request is already admitted`);
			return yield* sandbox
				.preRegisterPluginWorkflow({
					pluginId,
					executionId,
					scriptId: script.id,
					accountUserId: input.userId,
					executingUserId: input.userId,
					retain: (principal) =>
						Effect.gen(function* () {
							yield* lockTarget(input);
							yield* requests.lockTarget(
								`${operation.name}-admission:${input.retryOf ?? executionId}`,
							);
							if ((yield* requests.get(executionId)) !== null) {
								return yield* duplicate;
							}
							const payload = {
								...target,
								command,
								principal,
								executionId,
								entitySchemaPluginId: pluginId,
								entityScopeUserId: scopeOf(entity),
							} satisfies ProviderOperationPayload;
							const admitted = yield* requests.ensure({ ...requestInput, payload });
							if (admitted.id !== executionId || admitted.state !== "queued") {
								return yield* duplicate;
							}
							if (admitted.joinedTo !== null) {
								yield* jobs.expedite(job, admitted.joinedTo, priority);
								return false;
							}
							yield* jobs.enqueue(
								job,
								{ requestId: executionId },
								{ priority, key: executionId, userId: input.userId },
							);
							return true;
						}).pipe(Effect.mapError((error) => toSandboxRunError(error, "infrastructure"))),
				})
				.pipe(
					Effect.map((pin) => pin.registrationStatus !== "not-required"),
					Effect.catchIf(
						(error) => error === duplicate,
						() => Effect.succeed(false),
					),
					Effect.catchTag("SandboxRunError", recordAdmissionFailure),
				);
		},
		Effect.mapError((error) => toSandboxRunError(error, "infrastructure")),
	);

	/** The entity, once the request's actor, plugin and provider may still act on it. */
	const authorize = Effect.fnUntraced(function* (payload: ProviderOperationPayload, lock: boolean) {
		const { principal } = payload;
		const transaction = new WriteTransaction();
		const owner = definitionOwner(payload.entitySchemaPluginId);
		yield* checks.check({ writeContext: principal }, owner, payload.entityScopeUserId, transaction);
		yield* checks.check(payload.command, owner, payload.entityScopeUserId, transaction);
		if (lock) {
			yield* lockTarget(payload);
		}
		const entity = yield* findEntity(payload, lock);
		const provider = yield* runtime.findProviderAvailableToUser(payload.userId, payload.providerId);
		const keys = principal.metadata[inputs]?.[payload.entitySchemaSlug];
		if (
			!entity ||
			entity.populatedAt === null ||
			entity.userId !== payload.entityScopeUserId ||
			!matchesTarget(entity, payload) ||
			provider?.pluginId !== payload.entitySchemaPluginId ||
			keys === undefined ||
			principal.providerId !== payload.providerId ||
			principal.pluginRevision?.id !== payload.entitySchemaPluginId ||
			principal.subject.type !== "user" ||
			principal.subject.userId !== payload.userId
		) {
			return yield* invalid(`${label} entity or provider identity is unavailable`);
		}
		if (entity[generation] !== payload.sourceGeneration) {
			return yield* invalid(`${label} source changed`);
		}
		return { keys, entity };
	});

	const admitExecution = Effect.fn("ProviderOperation.admitExecution")(
		function* (payload: ProviderOperationPayload) {
			const { keys, entity } = yield* session.transaction(authorize(payload, false));
			const properties = yield* selectProviderInputProperties(label, entity.properties, keys);
			const contextError = sandboxContextError({
				properties,
				name: entity.name,
				language: payload.language,
				externalId: payload.externalId,
				entitySchemaSlug: payload.entitySchemaSlug,
			});
			if (contextError) {
				return yield* invalid(contextError);
			}
			return { properties, name: entity.name } satisfies ProviderOperationExecution;
		},
		Effect.mapError((error) => toSandboxRunError(error, "infrastructure")),
	);

	/** Writes a result while its attempt is the latest work on an unchanged source. */
	const commit = Effect.fn("ProviderOperation.commit")(function* <A, E, R>(
		payload: ProviderOperationPayload,
		attempt: number,
		write: Effect.Effect<A, E, R>,
	) {
		return yield* session.transaction(
			Effect.gen(function* () {
				yield* authorize(payload, true);
				if (
					!(yield* requests.ownsWrites(payload.executionId, attempt)) ||
					!(yield* requests.isLatest(payload.executionId))
				) {
					return yield* invalid(`${label} request was superseded`);
				}
				return yield* write;
			}),
		);
	});

	return { commit, request, admitExecution };
});
