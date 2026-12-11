export const SANDBOX_COMPILER_WARM_UP_SOURCE = `import { defineAssistantProgram } from "@ryot-io/plugin-backend-sdk/agent";
import { Schema } from "@ryot-io/plugin-kit/effect";
export default defineAssistantProgram({ slug: "compiler-warm-up", name: "Compiler warm-up", input: Schema.Struct({}), output: Schema.Unknown,
 run: (_input, host) => host.invokeCapability({ id: "kernel:collections.list", input: {} }) });`;
