export const checkpointPauseSource = (slug: string) => `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
export default defineOperation({ name: "Checkpoint pause", slug: ${JSON.stringify(slug)}, input: Schema.Struct({}), output: Schema.Null,
  run: () => Effect.sleep(1000).pipe(Effect.as({ output: null })) });
`;
