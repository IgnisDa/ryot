import type { Effect } from "@ryot-io/plugin-backend-sdk/workflow";

import type { Equal } from "./type-assertions.js";

true satisfies Equal<Extract<keyof typeof Effect, "clockWith" | "randomWith">, never>;
