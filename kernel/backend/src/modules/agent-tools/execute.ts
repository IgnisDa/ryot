import type { Capability } from "@ryot-app/contract/schema/capability";
import type { JsonValue } from "@ryot-app/contract/schema/json";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { type Effect, Schema } from "effect";

import type { AuthService } from "#modules/accounts/auth/service";

import { capabilityDeclarations } from "./declarations";

export type WriteRequest = {
	readonly index: number;
	readonly input: JsonValue;
	readonly capability: Capability;
};

/** A caller's confirmation of the writes of code it runs. */
export type WriteGate = {
	/** Whether the caller approves the write; a credential no longer valid refuses it with that error. */
	readonly authorize: (
		request: WriteRequest,
	) => Effect.Effect<boolean, AgentRunSuspended | WriteCredentialError>;
};

type WriteCredentialError = Effect.Error<
	ReturnType<AuthService["Service"]["resolveRequestCredential"]>
>;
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
export const manifest = defineManifest({ kind: "script", name: "Agent execution", slug: "agent.execute" });
export default defineScript({
  manifest,
  input: Schema.Struct({}),
  output: Schema.Unknown,
  run: (_input, host) => {
    function call<Id extends keyof Capabilities>(id: Id, input: Capabilities[Id]["input"]): Promise<Capabilities[Id]["output"]>;
    function call(id: string, input: Json): Promise<unknown> {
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
${capabilityDeclarations(capabilities)}
import { defineManifest, defineScript } from "@ryot-app/plugin-backend-sdk/agent";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
`;
