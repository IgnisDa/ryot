import type { Effect } from "effect";
import { Context } from "effect";

import type { SlotPlan } from "./memory-plan";

// Host calls reach application persistence; the host bounds that work through this scope so a burst
// of nested calls cannot exhaust the application's own connections.
export class SandboxHostCallScope extends Context.Service<
	SandboxHostCallScope,
	{ readonly bound: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R> }
>()("@ryot-io/sandbox/host/config/SandboxHostCallScope") {}

export class SandboxHostConfig extends Context.Service<
	SandboxHostConfig,
	{
		readonly runId: string;
		readonly plan: SlotPlan;
		readonly tempDirectory: string;
		readonly allowMissingLandlock: boolean;
	}
>()("@ryot-io/sandbox/host/config/SandboxHostConfig") {}
