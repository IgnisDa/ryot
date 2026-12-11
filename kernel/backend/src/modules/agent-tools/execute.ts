import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import type { Capability } from "@ryot-io/contract/schema/capability";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { type Effect, Schema } from "effect";

import type { AuthService } from "#modules/accounts/auth/service";

import { capabilityDeclarations } from "./declarations";

/** A caller's confirmation of the writes of code it runs and of the plugin activations it asks for. */
export type WriteGate = {
	/** Whether the caller approves the write; a credential no longer valid refuses it with that error. */
	readonly authorize: (
		request: WriteRequest,
	) => Effect.Effect<boolean, AgentRunSuspended | WriteCredentialError>;
	/** Whether the caller approves what activating a plugin adds and changes, as `authorize` decides. */
	readonly authorizeActivation: (
		review: PluginActivationReview,
	) => Effect.Effect<boolean, AgentRunSuspended | WriteCredentialError>;
};

type WriteCredentialError = Effect.Error<
	ReturnType<AuthService["Service"]["resolveRequestCredential"]>
>;

type WriteRequest = {
	readonly index: number;
	readonly input: JsonValue;
	readonly capability: Capability;
};
/** The caller cannot decide a write yet, such as an MCP client that answers in its next request. */
export class AgentRunSuspended extends Schema.TaggedError<
	AgentRunSuspended,
	{ readonly brand: unique symbol }
>()("AgentRunSuspended", {}) {}

export const changeDeclined = kernelMessage("error.agent-tools.change-declined");
export const confirmationUnavailable = kernelMessage("error.agent-tools.confirmation-unavailable");

export const referencedCapabilities = (code: string, capabilities: readonly Capability[]) =>
	capabilities.filter((capability) =>
		["'", '"', "`"].some((quote) => code.includes(`${quote}${capability.id}${quote}`)),
	);

export const executeSource = (code: string, capabilities: readonly Capability[]) =>
	`const run = async (ryot: Ryot): Promise<unknown> => {${code}
};
interface Ryot {
  call<Id extends keyof Capabilities>(id: Id, input: Capabilities[Id]["input"]): Promise<Capabilities[Id]["output"]>;
}
export default defineAssistantProgram({
  slug: "agent.execute",
  name: "Agent execution",
  input: Schema.Struct({}),
  output: Schema.Unknown,
  run: (_input, host) => {
    function call<Id extends keyof Capabilities>(id: Id, input: Capabilities[Id]["input"]): Promise<Capabilities[Id]["output"]>;
    function call(id: string, input: Schema.Json): Promise<unknown> {
      return Effect.runPromise(
        host.invokeCapability({ id, input }).pipe(
          Effect.mapError(
            (error) =>
              new Error(error.data === undefined ? error.message : error.message + ": " + JSON.stringify(error.data)),
          ),
        ),
      );
    }
    return Effect.tryPromise({
      try: async () => (await run({ call })) ?? null,
      catch: (error) => (error instanceof Error ? error.message : String(error)),
    });
  },
});
${capabilityDeclarations(capabilities, ["run", "Ryot", "Effect", "defineAssistantProgram"])}
import { defineAssistantProgram } from "@ryot-io/plugin-backend-sdk/agent";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
`;
