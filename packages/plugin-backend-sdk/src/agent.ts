import type { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";

import type { SandboxHostMethodMap } from "./core/host-contracts";
import type { ExecutionMetadata } from "./core/script-manifest";
import { type DefinitionIdentity, SANDBOX_SCRIPT_DEFINITION } from "./driver";

export type AgentHost = Pick<SandboxHostMethodMap, "log" | "span" | "invokeCapability">;

/** The assistant's wrapper for model-written code; plugin sources cannot import it. */
export const defineAssistantProgram = <
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.Codec<unknown, unknown>,
	Failure,
>(
	definition: DefinitionIdentity & {
		readonly input: Input;
		readonly output: Output;
		readonly run: (
			input: Input["Type"],
			host: AgentHost,
			execution: ExecutionMetadata,
		) => Effect.Effect<Output["Type"], Failure>;
	},
) => ({
	...definition,
	definitionType: SANDBOX_SCRIPT_DEFINITION,
	manifest: { slug: definition.slug, name: definition.name, kind: "assistant-program" as const },
});
