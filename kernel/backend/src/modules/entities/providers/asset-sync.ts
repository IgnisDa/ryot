import { DbError, SandboxRunError, toSandboxRunError } from "@ryot-app/contract/errors";
import type { ProviderAsset } from "@ryot-app/contract/modules/assets/schemas";
import type { SandboxExecutionSubject } from "@ryot-app/contract/modules/scripts/schemas";
import { EntityId, UserId } from "@ryot-app/contract/schema/brands";
import type { JsonValue } from "@ryot-app/contract/schema/json";
import { providerAssetsResultSchema } from "@ryot-app/plugin-backend-sdk/provider";
import { sha256Base64Url } from "@ryot-app/ts-utils/crypto";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { Context, Effect, Layer, Schema } from "effect";

import { selectProviderInputProperties } from "#modules/entities/provider-inputs";
import { EntitiesRepository } from "#modules/entities/repository";
import { publishEntityUpdated } from "#modules/live-updates/publish";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import type { CronTask } from "#modules/scheduler/types";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue, makeJobKind } from "#platform/jobs/queue";
import { registerJobHandler } from "#platform/jobs/worker";

import { ProviderAssetRepository } from "./asset-repository";
import { consumeProviderInventory } from "./inventory";

const ProviderAssetJob = makeJobKind("provider-asset-sync", {
	concurrency: 2,
	maxAttempts: 3,
	payload: Schema.Struct({
		entityId: EntityId,
		requestId: Schema.String,
		ownerId: Schema.NullOr(UserId),
		requester: Schema.NullOr(UserId),
		preferred: Schema.Array(Schema.String),
	}),
});

const decodePage = Schema.decodeUnknownEffect(providerAssetsResultSchema);

export class ProviderAssetAdmission extends Context.Service<ProviderAssetAdmission>()(
	"@ryot-app/kernel-backend/modules/entities/providers/asset-sync/ProviderAssetAdmission",
	{
		make: Effect.gen(function* () {
			const repository = yield* ProviderAssetRepository;
			const queue = yield* JobQueue;
			const session = yield* DatabaseSession;

			const request = Effect.fnUntraced(function* (
				target: Omit<typeof ProviderAssetJob.payload.Type, "requestId">,
				cause: string,
			) {
				const requestId = sha256Base64Url(stableStringify([target.entityId, cause]));
				yield* repository.request(target.entityId, requestId);
				yield* queue
					.enqueue(
						ProviderAssetJob,
						{ ...target, requestId },
						{
							id: `provider-assets-${requestId}`,
							...(target.ownerId === null ? {} : { userId: target.ownerId }),
							priority: 2,
						},
					)
					.pipe(Effect.catchTag("SchemaError", (error) => new DbError({ message: error.message })));
			});

			const saveDetails = Effect.fnUntraced(function* (input: {
				readonly cause: string;
				readonly ownerId: null | UserId;
				readonly requester: null | UserId;
				readonly items: readonly {
					readonly entityId: EntityId;
					readonly assets: undefined | readonly ProviderAsset[];
				}[];
			}) {
				const declared = new Set(
					(yield* repository.declaredIds(input.items.map(({ entityId }) => entityId))).map(
						({ id }) => id,
					),
				);
				for (const { assets, entityId } of input.items) {
					const supplemented = declared.has(entityId);
					if (supplemented) {
						yield* request(
							{
								entityId,
								ownerId: input.ownerId,
								requester: input.requester,
								preferred: assets?.map(({ sourceId }) => sourceId) ?? [],
							},
							input.cause,
						);
					}
					if (
						assets !== undefined &&
						(!supplemented || !(yield* repository.hasPublished(entityId)))
					) {
						const generation = `details-${input.cause}`;
						yield* repository.writePage({ assets, entityId, start: 0, generation });
						yield* repository.publish(entityId, generation, []);
					}
				}
			});

			const backfill = (cause: string) =>
				session.transaction(
					Effect.gen(function* () {
						const entries = yield* repository.backfillTargets(100);
						for (const { id, userId } of entries) {
							const ownerId = userId === null ? null : UserId.make(userId);
							yield* request(
								{
									ownerId,
									requester: ownerId,
									entityId: EntityId.make(id),
									preferred: yield* repository.primarySources(id),
								},
								cause,
							);
						}
					}),
				);
			return { backfill, saveDetails };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(ProviderAssetRepository.layer),
	);
}

const synchronizeAssets = Effect.fnUntraced(function* (
	job: typeof ProviderAssetJob.payload.Type,
	attempt: number,
) {
	const repository = yield* ProviderAssetRepository;
	const entities = yield* EntitiesRepository;
	const session = yield* DatabaseSession;
	const scripts = yield* ScriptExecutionService;
	const registry = yield* SandboxRepository;
	const runtime = yield* PluginRuntimeResolver;
	const { entityId, requestId } = job;
	const ownsRequest = repository.ownsRequest(entityId, requestId);
	const target = yield* entities.getById(entityId);
	if (!target || target.providerId === null || target.externalId === null) {
		return yield* Effect.void;
	}
	const started = yield* session.transaction(
		Effect.gen(function* () {
			if (!(yield* ownsRequest)) {
				return false;
			}
			yield* repository.clearUnpublished(entityId);
			return true;
		}),
	);
	if (!started) {
		return yield* Effect.void;
	}

	const script = yield* job.ownerId === null
		? runtime.resolveAssetScript(target.providerId)
		: runtime.resolveUserAssetScript(job.ownerId, target.providerId);
	const keys = script.metadata.assetInputs?.[target.entitySchemaSlug];
	if (!keys) {
		return yield* Effect.void;
	}
	const subject: SandboxExecutionSubject =
		job.ownerId === null ? { type: "system" } : { type: "user", userId: job.ownerId };
	const principal = yield* registry.getScriptPin(script.id, undefined, subject);
	const pluginRevision = principal?.pluginRevision;
	if (!pluginRevision) {
		return yield* new SandboxRunError({
			kind: "missing-artifact",
			message: "Provider asset script is unavailable",
		});
	}
	const { externalId, entitySchemaSlug } = target;
	const canonical = Schema.is(Schema.Record(Schema.String, Schema.Unknown))(target.properties)
		? target.properties
		: {};
	const properties = yield* selectProviderInputProperties("Provider assets", canonical, keys);
	const fetchPage = (continuation: JsonValue, index: number) =>
		Effect.gen(function* () {
			const result = yield* scripts.executeScript({
				subject,
				pluginRevision,
				lane: "background",
				scriptId: script.id,
				executionId: `provider-assets-${requestId}-${attempt}-${index}`,
				input: {
					operation: "assets",
					input: { properties, externalId, continuation, entitySchemaSlug },
				},
			});
			if (result.error) {
				return yield* new SandboxRunError(result.error);
			}
			return yield* decodePage(result.value).pipe(
				Effect.mapError((error) => toSandboxRunError(error, "invalid-output")),
			);
		});

	let position = 0;
	const completed = yield* consumeProviderInventory({
		name: "assets",
		nextPage: fetchPage,
		firstPage: fetchPage(null, 0),
		pageLabel: "Provider asset pages",
		write: ({ assets }) =>
			session.transaction(
				Effect.gen(function* () {
					if (!(yield* ownsRequest)) {
						return false;
					}
					yield* repository.writePage({ assets, entityId, start: position, generation: requestId });
					position += assets.length;
					return true;
				}),
			),
	}).pipe(
		Effect.onError(() =>
			session
				.transaction(
					Effect.gen(function* () {
						if (yield* ownsRequest) {
							yield* repository.clearUnpublished(entityId);
						}
					}),
				)
				.pipe(
					Effect.catchCause((cause) =>
						Effect.logWarning("Provider asset staging cleanup failed", cause),
					),
				),
		),
	);
	if (completed) {
		yield* session.transaction(
			Effect.gen(function* () {
				if (yield* ownsRequest) {
					yield* repository.publish(entityId, requestId, job.preferred);
					if (job.requester !== null) {
						yield* publishEntityUpdated(entityId, "enrichment-updated", [job.requester]);
					}
				}
			}),
		);
	}
	return yield* Effect.void;
});

export const ProviderAssetJobLive = registerJobHandler(ProviderAssetJob, (payload, job) =>
	synchronizeAssets(payload, job.attempt),
).pipe(Layer.provide(ProviderAssetRepository.layer));

export const providerAssetBackfillTask: CronTask<never, ProviderAssetAdmission> = {
	name: "provider-asset-backfill",
	run: ({ executionId }) =>
		Effect.flatMap(ProviderAssetAdmission, (admission) => admission.backfill(executionId)).pipe(
			Effect.catchCause((cause) => Effect.logWarning("Provider asset backfill failed", cause)),
		),
};
