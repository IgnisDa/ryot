import { Option, Result, Schema } from "effect";

import { MiB, SANDBOX_LIMITS } from "../protocol/limits";
import { SIDECAR_PROTOCOL_LIMITS } from "../protocol/messages";
import {
	SANDBOX_LARGEST_CALL_BYTES,
	SANDBOX_LARGEST_INLINE_BATCH_BYTES,
	sandboxTransientPermitBytes,
} from "./transient-memory";

const processBytes = SANDBOX_LIMITS.sidecar.rssOverheadBytes;
const defaultMemoryBudgetBytes = 1536 * MiB;
export const isolateBytes =
	SANDBOX_LIMITS.isolate.heapBytes +
	SANDBOX_LIMITS.isolate.externalBytes +
	SANDBOX_LIMITS.sidecar.heapHeadroomBytes;
const fixedStackAndStagingBytes = 15 * MiB;
const runStartBytes = 28 * MiB;
// A host call reaches the backend before any memory is granted for it. The sidecar encodes one
// message of a run at a time (5 MiB) and the backend assembles that one (4 MiB); each other
// outstanding call is only its argument text, waiting on either side (1.5 MiB).
const arrivingCallBytes = 9 * MiB + (SANDBOX_LIMITS.bridge.outstandingHostCalls - 1) * 1.5 * MiB;
// Isolate, fixed stack and staging, run start, arriving host calls, then the done text Rust holds
// before disposal.
const runBytes =
	isolateBytes +
	fixedStackAndStagingBytes +
	runStartBytes +
	arrivingCallBytes +
	SIDECAR_PROTOCOL_LIMITS.messageBytes.done;
const ordinaryCallBytes = sandboxTransientPermitBytes("httpCall", 0);

export type SlotPlan = {
	readonly slots: number;
	readonly residentBytes: number;
	readonly capacityBytes: number;
	/** How many slots runs nobody waits for may hold while no person is using the server. */
	readonly backgroundLimit: number;
	readonly slotBytes: { readonly run: number; readonly process: number };
	/** The memory every run's host calls share. */
	readonly hostCalls: {
		/** What one run, and what all runs nobody waits for together, may hold of it. */
		readonly shareBytes: number;
		readonly capacityBytes: number;
	};
};

class SlotPlanRefusal extends Schema.TaggedError<
	SlotPlanRefusal,
	{ readonly brand: unique symbol }
>()("SlotPlanRefusal", { message: Schema.String }) {}

const refuse = (message: string) => Result.fail(new SlotPlanRefusal({ message }));

// One run needs room for the largest inline batch. Beside other runs, a share must still leave room
// for the largest call of a run outside it, and every run gets room for an ordinary call.
const minimumHostCallBytes = (slots: number) =>
	Math.max(
		SANDBOX_LARGEST_INLINE_BATCH_BYTES + (slots > 1 ? SANDBOX_LARGEST_CALL_BYTES : 0),
		slots * ordinaryCallBytes,
	);

// Beside the slots stand the resident system core process and one lazy process. Further lazy
// processes take the bytes of slots that hold no run.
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
	const residentBytes = processBytes;
	const reservedBytes = residentBytes + processBytes;
	const hostCallBytes = (count: number) => budget - reservedBytes - count * runBytes;
	let slots = 0;
	while (hostCallBytes(slots + 1) >= minimumHostCallBytes(slots + 1)) {
		slots += 1;
	}
	if (slots < 1) {
		return refuse("Sandbox memory budget cannot fit the reserved processes and one slot");
	}
	const capacityBytes = hostCallBytes(slots);
	return Result.succeed({
		slots,
		residentBytes,
		backgroundLimit: Math.max(1, slots - 1),
		capacityBytes: reservedBytes + slots * runBytes,
		slotBytes: { run: runBytes, process: processBytes },
		hostCalls: {
			capacityBytes,
			shareBytes: slots > 1 ? capacityBytes - SANDBOX_LARGEST_CALL_BYTES : capacityBytes,
		},
	});
};
