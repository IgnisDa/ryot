import {
	POLICY_SAFE_SANDBOX_CAPABILITIES,
	type SandboxHostCapability,
} from "@ryot-io/contract/modules/scripts/wire";
import type { UserId } from "@ryot-io/contract/schema/brands";
import type { SandboxHostImplementationMap } from "@ryot-io/plugin-backend-sdk/core";
import type { SandboxHostError } from "@ryot-io/plugin-backend-sdk/wire";
import { sandboxHostFailure, type SandboxRunInput } from "@ryot-io/sandbox/host/invocation";
import { Effect } from "effect";

import { isDryRunSubject, type ScriptExecutionPrincipal } from "./principal";

type SandboxCapabilitySystemKind = "operation" | "automation";
type SandboxCapabilitySubject =
	"user" | "agent" | "system" | "projection" | "automation-run" | "publication-visitor";
type SandboxCapabilityRequirement = {
	readonly bridge: boolean;
	readonly requiresSystemPlugin?: boolean;
	readonly subjects: readonly SandboxCapabilitySubject[];
	readonly systemKinds?: readonly SandboxCapabilitySystemKind[];
};

const SANDBOX_CAPABILITY_REQUIREMENTS = {
	scratch: { subjects: [], bridge: false },
	"artifact-read": { subjects: [], bridge: false },
	invokeCapability: { bridge: true, subjects: ["agent"] as const },
	getOAuthAccessToken: { bridge: true, subjects: ["user"] as const },
	invalidateOAuthAccessToken: { bridge: true, subjects: ["user"] as const },
	getEntitlements: { bridge: true, subjects: ["user", "automation-run"] as const },
	httpCall: { bridge: true, subjects: ["user", "automation-run", "system"] as const },
	verifyManagedAssets: { bridge: true, subjects: ["user", "automation-run"] as const },
	setCachedValue: { bridge: true, subjects: ["user", "automation-run", "system"] as const },
	getPersistentValue: { bridge: true, subjects: ["user", "automation-run", "system"] as const },
	claimPersistentValue: { bridge: true, subjects: ["user", "automation-run", "system"] as const },
	listIntegrations: { bridge: true, subjects: ["user", "automation-run", "projection"] as const },
	getCurrentIntegration: {
		bridge: true,
		subjects: ["user", "automation-run", "projection"] as const,
	},
	getUserSettings: {
		bridge: true,
		subjects: ["user", "automation-run", "projection", "publication-visitor"] as const,
	},
	getUserPreferences: {
		bridge: true,
		subjects: ["user", "automation-run", "projection", "publication-visitor"] as const,
	},
	getCachedValue: {
		bridge: true,
		subjects: ["user", "automation-run", "system", "projection", "publication-visitor"] as const,
	},
	getPluginConfig: {
		bridge: true,
		subjects: ["user", "automation-run", "system", "projection", "publication-visitor"] as const,
	},
	log: {
		bridge: true,
		subjects: [
			"user",
			"automation-run",
			"system",
			"projection",
			"agent",
			"publication-visitor",
		] as const,
	},
	span: {
		bridge: true,
		subjects: [
			"user",
			"automation-run",
			"system",
			"projection",
			"agent",
			"publication-visitor",
		] as const,
	},
	executeRyotql: {
		bridge: true,
		requiresSystemPlugin: true,
		systemKinds: ["operation", "automation"] as const,
		subjects: ["user", "automation-run", "system", "projection", "publication-visitor"],
	},
} satisfies Record<SandboxHostCapability, SandboxCapabilityRequirement>;

/**
 * What a dry run may call: reads, outbound HTTP to origins its draft and active revision both allow,
 * and the run's own files.
 * Every other capability, including any added later, is refused, so nothing a dry run calls stores a
 * value.
 */
export const DRY_RUN_SANDBOX_CAPABILITIES = [
	...POLICY_SAFE_SANDBOX_CAPABILITIES,
	"httpCall",
	"getEntitlements",
	"getPersistentValue",
	"getOAuthAccessToken",
	"scratch",
	"artifact-read",
] as const satisfies readonly SandboxHostCapability[];

/** Why a dry run may not call `capability`, or undefined when it may or the run is no dry run. */
export const dryRunCapabilityRefusal = (
	input: Pick<ScriptRunInput, "principal">,
	capability: SandboxHostCapability,
) =>
	isDryRunSubject(input.principal.subject) &&
	!DRY_RUN_SANDBOX_CAPABILITIES.some((allowed) => allowed === capability)
		? `${capability} is not available to dry runs`
		: undefined;

const sandboxCapabilityRequirement = (
	capability: SandboxHostCapability,
): SandboxCapabilityRequirement => SANDBOX_CAPABILITY_REQUIREMENTS[capability];

export type ScriptHostImplementationMap = SandboxHostImplementationMap<ScriptRunInput>;

export type ScriptRunInput = Omit<SandboxRunInput, "principal"> & {
	readonly principal: ScriptExecutionPrincipal;
};

export type AdditionalScriptHostImplementationMap = Omit<
	ScriptHostImplementationMap,
	| "log"
	| "span"
	| "httpCall"
	| "setCachedValue"
	| "getCachedValue"
	| "getPersistentValue"
	| "claimPersistentValue"
>;

export type UserSandboxRunInput<Input extends ScriptRunInput = ScriptRunInput> = Input & {
	readonly principal: Input["principal"] & {
		readonly subject:
			| Extract<ScriptExecutionPrincipal["subject"], { readonly type: "user" }>
			| Extract<ScriptExecutionPrincipal["subject"], { readonly type: "projection" }>
			| Extract<ScriptExecutionPrincipal["subject"], { readonly type: "publication-visitor" }>
			| ({ readonly executionUserId: UserId } & Extract<
					ScriptExecutionPrincipal["subject"],
					{ readonly type: "automation-run" }
			  >);
	};
};

type CapabilitySubject<Capability extends SandboxHostCapability> =
	(typeof SANDBOX_CAPABILITY_REQUIREMENTS)[Capability]["subjects"][number];

type DirectUserSandboxRunInput<Input extends ScriptRunInput = ScriptRunInput> = Input & {
	readonly principal: Input["principal"] & {
		readonly subject: Extract<ScriptExecutionPrincipal["subject"], { readonly type: "user" }>;
	};
};

type AutomationRunSandboxRunInput<Input extends ScriptRunInput = ScriptRunInput> = Input & {
	readonly principal: Input["principal"] & {
		readonly subject: Extract<
			ScriptExecutionPrincipal["subject"],
			{ readonly type: "automation-run" }
		>;
	};
};

type SystemSandboxRunInput<Input extends ScriptRunInput = ScriptRunInput> = Input & {
	readonly principal: Input["principal"] & {
		readonly subject:
			| Extract<ScriptExecutionPrincipal["subject"], { readonly type: "system" }>
			| ({ readonly executionUserId: null } & Extract<
					ScriptExecutionPrincipal["subject"],
					{ readonly type: "automation-run" }
			  >);
	};
};

type SandboxRunInputForCapability<
	Capability extends SandboxHostCapability,
	Input extends ScriptRunInput = ScriptRunInput,
> =
	"agent" extends CapabilitySubject<Capability>
		? SandboxRunInputForSubject<Input, CapabilitySubject<Capability>>
		: "system" extends CapabilitySubject<Capability>
			? SandboxRunInputForSubject<Input, CapabilitySubject<Capability>>
			: UserSandboxRunInput<Input> &
					SandboxRunInputForSubject<Input, CapabilitySubject<Capability>>;

type SandboxRunInputForSubject<Input extends ScriptRunInput, Subject> = Subject extends "user"
	? DirectUserSandboxRunInput<Input>
	: Subject extends "agent"
		? Input & {
				readonly principal: Input["principal"] & {
					readonly subject: Extract<
						ScriptExecutionPrincipal["subject"],
						{ readonly type: "agent" }
					>;
				};
			}
		: Subject extends "projection" | "publication-visitor"
			? Input & {
					readonly principal: Input["principal"] & {
						readonly subject: Extract<
							ScriptExecutionPrincipal["subject"],
							{ readonly type: Subject }
						>;
					};
				}
			: Subject extends "automation-run"
				? AutomationRunSandboxRunInput<Input>
				: Subject extends "system"
					? SystemSandboxRunInput<Input>
					: never;

const sandboxCapabilityError = (
	input: Pick<ScriptRunInput, "principal">,
	capability: SandboxHostCapability,
) => {
	const requirement = sandboxCapabilityRequirement(capability);
	const subject = input.principal.subject;
	if (subject.type === "plugin-build") {
		return `${capability} is not available to plugin builds`;
	}
	const dryRunRefusal = dryRunCapabilityRefusal(input, capability);
	if (dryRunRefusal !== undefined) {
		return dryRunRefusal;
	}
	if (
		subject.type === "projection" &&
		!POLICY_SAFE_SANDBOX_CAPABILITIES.some((safe) => safe === capability)
	) {
		return `${capability} is not available to projection runs`;
	}
	if (!input.principal.metadata.capabilities?.includes(capability)) {
		return `${capability} is not declared by this script`;
	}
	if (
		subject.type === "automation-run" &&
		subject.stage === "before" &&
		!POLICY_SAFE_SANDBOX_CAPABILITIES.some((safe) => safe === capability)
	) {
		return `${capability} is not available to before-stage automation runs`;
	}
	const system =
		subject.type === "system" ||
		(subject.type === "automation-run" && subject.executionUserId === null);
	if (system) {
		if (!requirement.subjects.includes("system")) {
			return `${capability} is not available for system executions`;
		}
		if (
			requirement.systemKinds &&
			!requirement.systemKinds.some((kind) => kind === input.principal.metadata.kind)
		) {
			return `${capability} is not available to this system execution`;
		}
	} else if (!requirement.subjects.includes(subject.type)) {
		if (requirement.subjects.length === 1 && requirement.subjects[0] === "user") {
			return `${capability} is available only to user executions`;
		}
		return `${capability} is not available to this execution`;
	}
	if (
		system &&
		requirement.requiresSystemPlugin &&
		input.principal.pluginRevision?.scope !== "system"
	) {
		return `${capability} system access requires a pinned system plugin script`;
	}
	return undefined;
};

const isSandboxCapabilityInput = <
	Capability extends SandboxHostCapability,
	Input extends ScriptRunInput,
>(
	input: Input,
	capability: Capability,
): input is SandboxRunInputForCapability<Capability, Input> =>
	sandboxCapabilityError(input, capability) === undefined;

export const isSandboxCapabilityAllowed = (
	input: Pick<ScriptRunInput, "principal">,
	capability: SandboxHostCapability,
) => sandboxCapabilityError(input, capability) === undefined;

export const requireSandboxCapabilityInput = <
	Capability extends SandboxHostCapability,
	Input extends ScriptRunInput,
>(
	input: Input,
	capability: Capability,
): Effect.Effect<SandboxRunInputForCapability<Capability, Input>, SandboxHostError> => {
	if (!isSandboxCapabilityInput(input, capability)) {
		return sandboxHostFailure(
			sandboxCapabilityError(input, capability) ??
				`${capability} is not available to this execution`,
			{ operation: capability, code: "unavailable-operation" },
		);
	}
	return Effect.succeed(input);
};
