export const SANDBOX_COMPILER_WARM_UP_SOURCE = `import { defineAssistantProgram } from "@ryot-app/plugin-backend-sdk/agent";
import { Schema } from "@ryot-app/plugin-backend-sdk/effect";
export default defineAssistantProgram({ slug: "compiler-warm-up", name: "Compiler warm-up", input: Schema.Struct({}), output: Schema.Unknown,
 run: (_input, host) => host.invokeCapability({ id: "kernel:pages.list", input: {} }) });`;
