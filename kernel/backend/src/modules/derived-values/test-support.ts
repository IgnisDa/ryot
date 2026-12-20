import { Effect } from "effect";

import { Folds } from "./service";

export const unfoldedFolds = Folds.of({
	failed: () => Effect.void,
	rebuild: () => Effect.void,
	queue: () => Effect.succeed([]),
	fold: () => Effect.succeed(false),
	pendingRevisions: () => Effect.succeed([]),
});
