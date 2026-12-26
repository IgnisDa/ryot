import { isSandboxHostCapability } from "@ryot-io/contract/modules/scripts/wire";

import { MiB, SANDBOX_LIMITS } from "../protocol/limits";
import { SIDECAR_PROTOCOL_LIMITS } from "../protocol/messages";
import { sandboxHostPermit } from "./host-execution-policy";
import { SANDBOX_JSON_GRAPH_FACTOR } from "./json-bytes";

// Each permit covers the decoded argument graph plus the unit's result term, which holds the result
// from the host function until the sidecar has taken it. Inline batches also cover their evidence
// until the run ends.
export const SANDBOX_TRANSIENT_MEMORY = {
	evidenceCopies: 3,
	smallBytes: 8 * MiB,
	journalReadBytes: 8 * MiB,
	inlineValueBytes: 80 * MiB,
	inlineEvidenceBytes: 60 * MiB,
	ordinaryBytes: 56 * MiB + SIDECAR_PROTOCOL_LIMITS.messageBytes.hostResult,
} as const;

const controlResultBytes = new Map<string, number>([
	["inlineBatch", SANDBOX_TRANSIENT_MEMORY.smallBytes],
	["scratchWrite", SANDBOX_TRANSIENT_MEMORY.smallBytes],
	["journalRead", SANDBOX_TRANSIENT_MEMORY.journalReadBytes],
	["artifactReadRange", SANDBOX_TRANSIENT_MEMORY.smallBytes],
]);

const capabilityResultBytes = (name: string) =>
	isSandboxHostCapability(name) && sandboxHostPermit(name) === "small"
		? SANDBOX_TRANSIENT_MEMORY.smallBytes
		: SANDBOX_TRANSIENT_MEMORY.ordinaryBytes;

/** What a call needs before its arguments are decoded. An inline batch then asks for its settlement. */
export const sandboxTransientPermitBytes = (name: string, argsBytes: number) =>
	SANDBOX_JSON_GRAPH_FACTOR * argsBytes +
	(controlResultBytes.get(name) ?? capabilityResultBytes(name));

/**
 * What an inline batch needs to settle: its results' values, then the larger of the progress it
 * records and its entries beside the reply being encoded, then the reply the sidecar holds.
 */
export const sandboxInlineSettlementBytes = (valueBytes: number, evidenceBoundBytes: number) => {
	const replyBytes = Math.min(evidenceBoundBytes, SANDBOX_LIMITS.bridge.responseBytes);
	return (
		valueBytes +
		Math.max(
			SANDBOX_TRANSIENT_MEMORY.evidenceCopies * evidenceBoundBytes,
			(SANDBOX_TRANSIENT_MEMORY.evidenceCopies + 2) * replyBytes,
		) +
		Math.min(evidenceBoundBytes, SIDECAR_PROTOCOL_LIMITS.messageBytes.hostResult)
	);
};

export const SANDBOX_LARGEST_CALL_BYTES = sandboxTransientPermitBytes(
	"httpCall",
	SANDBOX_LIMITS.bridge.requestBytes,
);
export const SANDBOX_LARGEST_INLINE_BATCH_BYTES =
	sandboxTransientPermitBytes("inlineBatch", SANDBOX_LIMITS.bridge.requestBytes) +
	sandboxInlineSettlementBytes(
		SANDBOX_TRANSIENT_MEMORY.inlineValueBytes,
		SANDBOX_TRANSIENT_MEMORY.inlineEvidenceBytes / SANDBOX_TRANSIENT_MEMORY.evidenceCopies,
	);
