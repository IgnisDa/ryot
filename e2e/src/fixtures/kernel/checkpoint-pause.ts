export const checkpointPauseSource = (slug: string) => `
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
export default defineOperation({ name: "Checkpoint pause", slug: ${JSON.stringify(slug)}, input: Schema.Struct({}), output: Schema.Null,
  run: () => Effect.sleep(1000).pipe(Effect.as({ output: null })) });
`;
