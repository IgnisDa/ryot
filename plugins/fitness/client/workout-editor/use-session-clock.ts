import { useNow, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import type { DraftChange } from "./draft-ops";
import { resetStopwatch, toggleStopwatch, toggleWorkoutPause } from "./timers";

export function useSessionClock(input: {
	readonly active: boolean;
	readonly change: DraftChange;
	readonly draft: undefined | WorkoutEditorDraft;
}) {
	const { draft, change } = input;
	const schedule = useRyotSchedule();
	const now = useNow(
		1000,
		input.active && draft?.mode.kind === "live" && draft.endedAt === undefined,
	);
	return {
		now,
		resetStopwatch: () => change((current) => resetStopwatch(current).draft),
		togglePause: () => change((current) => toggleWorkoutPause(current, schedule.now()).draft),
		toggleStopwatch: () => change((current) => toggleStopwatch(current, schedule.now()).draft),
	};
}
