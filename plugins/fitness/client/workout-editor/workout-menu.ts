import { formatClock, type MenuItem } from "@ryot-io/plugin-ui-sdk";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import type { FitnessText } from "../messages";
import { stopwatchSeconds } from "./timers";
import type { EditorModel } from "./use-editor-model";

export const workoutMenuItems = (
	text: FitnessText,
	{ clock, status, overlays, measurement }: EditorModel,
	draft: WorkoutEditorDraft,
): MenuItem[] => {
	const stopwatch = stopwatchSeconds(draft, clock.now);
	const running = draft.stopwatchStartedAt !== undefined;
	return [
		...(status.live
			? [
					{
						key: "measurement",
						onSelect: measurement.log,
						label: text("client.measurements.log"),
						disabled: status.locked || measurement.unavailable,
					},
				]
			: []),
		{
			key: "attachments",
			onSelect: () => overlays.openMedia({ kind: "workout" }),
			label: text("client.editor.attachments-count", {
				count: draft.images.length + draft.videos.length,
			}),
		},
		{
			key: "reorder",
			label: text("client.reorder.title"),
			onSelect: () => overlays.open("reorder"),
		},
		{
			key: "supersets",
			label: text("property.supersets"),
			onSelect: () => overlays.open("supersets"),
		},
		{
			key: "bulk-delete",
			label: text("client.editor.delete-sets"),
			onSelect: () => overlays.open("bulk-delete"),
		},
		...(status.live
			? [
					{
						key: "stopwatch",
						disabled: status.locked,
						onSelect: clock.toggleStopwatch,
						label: text("client.timers.stopwatch-menu", {
							time: formatClock(stopwatch),
							action: running ? "pause" : "start",
						}),
					},
					...(stopwatch > 0 && !running
						? [
								{
									key: "reset-stopwatch",
									disabled: status.locked,
									onSelect: clock.resetStopwatch,
									label: text("client.timers.reset-stopwatch"),
								},
							]
						: []),
					{
						key: "preferences",
						label: text("client.editor.preferences"),
						onSelect: () => overlays.open("preferences"),
					},
				]
			: []),
		{
			key: "discard",
			destructive: true,
			disabled: status.discardBlocked,
			onSelect: () => overlays.open("discard"),
			label: text(
				status.live ? "client.overlays.discard-workout" : "client.overlays.discard-changes",
			),
		},
	];
};
