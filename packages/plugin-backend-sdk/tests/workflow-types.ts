import { Effect } from "@ryot-io/plugin-backend-sdk/workflow";

// @ts-expect-error workflows cannot access the live Clock service.
void Effect.clockWith;
// @ts-expect-error workflows cannot access the live Random service.
void Effect.randomWith;
