import { Effect, Layer, Option, Result } from "effect";

import { MiB } from "../protocol/limits";
import { bindSandboxHostFunctions } from "./bridge-adapter";
import { SandboxHostCallScope, SandboxHostConfig } from "./config";
import type { SandboxHostFunctions } from "./host-functions";
import type { SandboxHostImplementationMap } from "./invocation";
import { planSlots } from "./memory-plan";

export const slotPlan = (memoryBudgetMiB: number) =>
	Result.getOrThrow(
		planSlots({
			visibleMemoryBytes: 2 * memoryBudgetMiB * MiB,
			budgetBytes: Option.some(memoryBudgetMiB * MiB),
		}),
	);

export const makeSandboxHostConfigLayer = (overrides: Partial<SandboxHostConfig["Service"]> = {}) =>
	Layer.mergeAll(
		Layer.succeed(SandboxHostConfig, {
			runId: "test-run",
			plan: slotPlan(1536),
			tempDirectory: "./work",
			allowMissingLandlock: false,
			...overrides,
		}),
		Layer.succeed(SandboxHostCallScope, { bound: (effect) => effect }),
	);

export const testExecutionId = (label: string) => `${label}-${crypto.randomUUID()}`;

const unusedHostCall = () => Effect.die("Unexpected sandbox host dispatch");

type SandboxHostFunctionMap = Omit<SandboxHostImplementationMap, "log" | "span">;

const unusedSandboxHostFunctionMap = (
	overrides: Partial<SandboxHostFunctionMap>,
): SandboxHostFunctionMap => ({
	httpCall: unusedHostCall,
	executeRyotql: unusedHostCall,
	getCachedValue: unusedHostCall,
	setCachedValue: unusedHostCall,
	getPluginConfig: unusedHostCall,
	getUserSettings: unusedHostCall,
	getEntitlements: unusedHostCall,
	invokeCapability: unusedHostCall,
	listIntegrations: unusedHostCall,
	getPersistentValue: unusedHostCall,
	getUserPreferences: unusedHostCall,
	verifyManagedAssets: unusedHostCall,
	getOAuthAccessToken: unusedHostCall,
	claimPersistentValue: unusedHostCall,
	getCurrentIntegration: unusedHostCall,
	invalidateOAuthAccessToken: unusedHostCall,
	...overrides,
});

export const unusedSandboxHostFunctions = (
	overrides: Partial<SandboxHostFunctionMap> = {},
): SandboxHostFunctions["Service"] => {
	const implementations = unusedSandboxHostFunctionMap(overrides);
	return { bind: (input) => Effect.succeed(bindSandboxHostFunctions(implementations, input)) };
};
