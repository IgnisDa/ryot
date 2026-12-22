import { Effect } from "effect";

import type { input as browserInput } from "../src/input";

/** Nobody touches the computer while browser tests run, so this takes the person to be there. */
export const input: typeof browserInput = { watch: () => {}, state: Effect.succeed("active") };
