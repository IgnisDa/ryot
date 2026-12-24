import { SandboxRunError } from "@ryot-io/contract/errors";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { providerAssetsResultSchema } from "@ryot-io/plugin-backend-sdk/provider";
import { Context, Effect, Layer } from "effect";

import {
	makeProviderOperation,
	type ProviderOperation,
	ProviderOperationPayload,
	type ProviderOperationRequest,
} from "#modules/entities/enrichment/provider-operation";
import {
	makeEnrichmentJobKind,
	runEnrichmentRequest,
} from "#modules/entities/enrichment/request-job";
import { registerSandboxJobHandler, ScriptCalls } from "#modules/scripts/executions/calls";
import { CurrentJobLane, type JobContext } from "#platform/jobs/worker";

import { ProviderAssetRepository } from "./asset-repository";
import { consumeProviderInventory } from "./inventory";

export const ProviderAssetsJob = makeEnrichmentJobKind("provider-assets");

export const assetsOperation = {
	name: "assets",
	inputs: "assetInputs",
	job: ProviderAssetsJob,
	label: "Provider assets",
	generation: "assetGeneration",
	script: "resolveUserAssetScript",
} satisfies ProviderOperation;

export class ProviderAssetsService extends Context.Service<ProviderAssetsService>()(
	"@ryot-io/kernel-backend/modules/entities/providers/assets/ProviderAssetsService",
	{
		make: Effect.gen(function* () {
			const repository = yield* ProviderAssetRepository;
			const operation = yield* makeProviderOperation(assetsOperation);

			const synchronize = Effect.fn("ProviderAssetsService.synchronize")(function* (
				payload: ProviderOperationPayload,
				attempt: number,
			) {
				const calls = yield* ScriptCalls;
				const { entityId, externalId, entitySchemaSlug } = payload;
				const { properties } = yield* operation.admitExecution(payload);
				const clearStaged = operation.commit(payload, attempt, repository.clearStaged(entityId));
				yield* clearStaged;
				const lane = yield* CurrentJobLane;
				const fetchPage = (continuation: JsonValue, index: number) =>
					calls
						.run(
							{
								lane,
								principal: payload.principal,
								executionId: `${payload.executionId}-${attempt}-${index}`,
								input: {
									operation: "assets",
									input: { properties, externalId, continuation, entitySchemaSlug },
								},
							},
							providerAssetsResultSchema,
						)
						.pipe(
							Effect.flatMap((result) =>
								result.error
									? Effect.fail(new SandboxRunError(result.error))
									: Effect.succeed(result.output),
							),
						);
				let position = 0;
				const coverage = yield* consumeProviderInventory({
					name: "assets",
					nextPage: fetchPage,
					firstPage: fetchPage(null, 0),
					pageLabel: "Provider asset pages",
					write: ({ assets }) =>
						operation.commit(payload, attempt, repository.stage(entityId, position, assets)).pipe(
							Effect.map(() => {
								position += assets.length;
								return true;
							}),
						),
				}).pipe(
					Effect.onError(() =>
						clearStaged.pipe(
							Effect.catchCause((cause) =>
								Effect.logDebug("Staged provider assets were left for the next attempt", cause),
							),
						),
					),
				);
				yield* coverage === "complete"
					? operation.commit(
							payload,
							attempt,
							repository.publish(entityId, payload.sourceGeneration),
						)
					: clearStaged;
			});

			return {
				synchronize,
				request: (input: Omit<ProviderOperationRequest, "language">) =>
					operation.request({ ...input, language: null }),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const runProviderAssetsJob = Effect.fn("ProviderAssetsJob")(function* (
	{ requestId }: typeof ProviderAssetsJob.payload.Type,
	job: JobContext,
) {
	const { synchronize } = yield* ProviderAssetsService;
	yield* runEnrichmentRequest({
		job,
		requestId,
		run: synchronize,
		kind: ProviderAssetsJob,
		payload: ProviderOperationPayload,
	});
});

export const ProviderAssetsJobLive = registerSandboxJobHandler(
	ProviderAssetsJob,
	runProviderAssetsJob,
);
