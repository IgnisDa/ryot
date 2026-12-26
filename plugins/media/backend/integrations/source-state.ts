import type { CoreSandboxHostMethodMap } from "@ryot-io/plugin-backend-sdk/core";
import { DateTime, Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { integrationRecordId } from "./identity";
import type { MediaIntegrationConfirmation } from "./schemas";

const SOURCE_EVENT = "integration-source-event";

const CompletionState = Schema.Struct({
	expiresAt: Schema.Finite,
	keys: Schema.Array(Schema.String),
});
const completionJson = Schema.fromJsonString(CompletionState);

export const sourceEventOperationId = (parts: ReadonlyArray<number | string>) =>
	integrationRecordId([SOURCE_EVENT, ...parts]);

/** Identifies an event read from a source; its keys are claimed until `expiresAt` once it is saved. */
export const claimedSourceEvent = Effect.fn(function* (input: {
	readonly expiresAt: number;
	readonly sourceLabel: string;
	readonly keys: readonly string[];
	readonly sourceIdentifier: string;
	readonly id: ReadonlyArray<number | string>;
}) {
	const { keys, expiresAt, sourceLabel, sourceIdentifier } = input;
	const recordId = yield* Schema.encodeEffect(completionJson)({ keys, expiresAt }).pipe(
		Effect.orDie,
	);
	return {
		operationId: yield* sourceEventOperationId(input.id),
		attribution: { recordId, sourceLabel, sourceIdentifier },
	};
});

export const confirmIntegrationSource = Effect.fn(function* (
	confirmation: typeof MediaIntegrationConfirmation.Type,
	host: Pick<CoreSandboxHostMethodMap, "claimPersistentValue">,
) {
	const now = DateTime.toEpochMillis(yield* DateTime.now);
	for (const operation of confirmation.confirmed) {
		if (
			operation.result !== "created" ||
			!operation.operationId.startsWith(`["${SOURCE_EVENT}",`) ||
			!operation.attribution.recordId
		) {
			continue;
		}
		const state = yield* Schema.decodeEffect(completionJson)(operation.attribution.recordId);
		const ttlSeconds = Math.ceil((state.expiresAt - now) / 1000);
		if (ttlSeconds <= 0) {
			continue;
		}
		for (const key of state.keys) {
			yield* host.claimPersistentValue(key, true, ttlSeconds);
		}
	}
	return { chunkFiles: [] };
});
