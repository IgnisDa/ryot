import { Option, Result, Schema } from "effect";

import { MiB, SANDBOX_LIMITS } from "../protocol/limits";
import { SIDECAR_PROTOCOL_LIMITS } from "../protocol/messages";
import { sandboxTransientPermitBytes } from "./transient-memory";

const processBytes = SANDBOX_LIMITS.sidecar.rssOverheadBytes;
const defaultMemoryBudgetBytes = 1536 * MiB;
export const isolateBytes =
	SANDBOX_LIMITS.isolate.heapBytes +
	SANDBOX_LIMITS.isolate.externalBytes +
	SANDBOX_LIMITS.sidecar.heapHeadroomBytes;
const fixedStackAndStagingBytes = 15 * MiB;
const runStartBytes = 28 * MiB;
const inboundFrameBytes = 4 * MiB;
const rustEncodingBytes = 5 * MiB;
// Isolate, fixed stack and staging, run start, then per outstanding host call its inbound frame,
// Rust encoding and Rust result delivery, then the done text Rust holds before disposal.
const runBytes =
	isolateBytes +
	fixedStackAndStagingBytes +
	runStartBytes +
	SANDBOX_LIMITS.bridge.outstandingHostCalls *
		(inboundFrameBytes + rustEncodingBytes + SIDECAR_PROTOCOL_LIMITS.messageBytes.hostResult) +
	SIDECAR_PROTOCOL_LIMITS.messageBytes.done;
const hostCallBytes = sandboxTransientPermitBytes(
	"inlineBatch",
	SANDBOX_LIMITS.bridge.requestBytes,
);

export type SlotPlan = {
	readonly slots: number;
	readonly residentBytes: number;
	readonly capacityBytes: number;
	readonly backgroundLimit: number;
	readonly slotBytes: {
		readonly run: number;
		readonly process: number;
		readonly hostCalls: number;
	};
};

class SlotPlanRefusal extends Schema.TaggedError<
	SlotPlanRefusal,
	{ readonly brand: unique symbol }
>()("SlotPlanRefusal", { message: Schema.String }) {}

const refuse = (message: string) => Result.fail(new SlotPlanRefusal({ message }));

// A slot holds one run, a lazy process for it and the run's own host-call memory, beside the
// resident system core process and one more lazy process, which keeps an idle owner's process warm
// while every slot runs.
export const planSlots = (input: {
	readonly visibleMemoryBytes: number;
	readonly budgetBytes: Option.Option<number>;
}): Result.Result<SlotPlan, SlotPlanRefusal> => {
	const visible = input.visibleMemoryBytes;
	if (!Number.isSafeInteger(visible) || visible <= 0) {
		return refuse("Sandbox effective host memory is unavailable");
	}
	const halfMemory = Math.floor(visible / 2);
	const budget = Option.getOrElse(input.budgetBytes, () =>
		Math.min(defaultMemoryBudgetBytes, halfMemory),
	);
	if (budget > halfMemory) {
		return refuse("Sandbox memory budget exceeds half the effective host memory");
	}
	const slotBytes = { run: runBytes, process: processBytes, hostCalls: hostCallBytes };
	const residentBytes = processBytes;
	const reservedBytes = residentBytes + processBytes;
	const slots = Math.floor(
		(budget - reservedBytes) / (slotBytes.run + slotBytes.process + slotBytes.hostCalls),
	);
	if (slots < 1) {
		return refuse("Sandbox memory budget cannot fit the reserved processes and one slot");
	}
	return Result.succeed({
		slots,
		slotBytes,
		residentBytes,
		backgroundLimit: Math.max(1, slots - 1),
		capacityBytes: reservedBytes + slots * (slotBytes.run + slotBytes.process),
	});
};
