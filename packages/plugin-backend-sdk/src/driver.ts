import type { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import type { PolicyHost, ScriptHost } from "./core/script-host";
import type { ExecutionMetadata, SandboxManifest } from "./core/script-manifest";

/** The identity a definition declares; the compiler reads both as string literals. */
export type DefinitionIdentity = { readonly slug: string; readonly name: string };

type ScriptExecution<
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.Codec<unknown, unknown>,
	Manifest extends SandboxManifest,
	Failure,
> = {
	readonly input: Input;
	readonly output: Output;
	readonly run: (
		input: Input["Type"],
		host: Manifest extends
			| { readonly kind: "query" }
			| { readonly kind: "automation"; readonly automationType: "policy" }
			? PolicyHost
			: ScriptHost,
		execution: ExecutionMetadata,
	) => Effect.Effect<Output["Type"], Failure>;
};

export const SANDBOX_SCRIPT_DEFINITION = "ryot:sandbox-script" as const;
export type GenericScriptDefinition<
	Manifest extends SandboxManifest,
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.Codec<unknown, unknown>,
	Failure,
> = ScriptExecution<Input, Output, Manifest, Failure> & {
	readonly manifest: Manifest;
	readonly definitionType: typeof SANDBOX_SCRIPT_DEFINITION;
};
