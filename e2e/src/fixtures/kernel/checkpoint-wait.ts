export const checkpointWaitSource = (slug: string) => `
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
export default defineOperation({ name: "Checkpoint wait", slug: ${JSON.stringify(slug)}, input: Schema.Int, output: Schema.Null,
  run: (milliseconds) => Effect.sleep(Math.min(milliseconds, 1000)).pipe(Effect.as({ output: null })) });
`;
