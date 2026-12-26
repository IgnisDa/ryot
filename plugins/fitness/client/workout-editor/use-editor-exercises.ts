import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { useEffect, useMemo, useState } from "react";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import type { PickerExercise } from "./picker-model";
import { editorExercisesQuery } from "./queries";
import type { useWorkoutEditor } from "./use-workout-editor";

/** The exercises the draft refers to, with what the picker knew of new ones until they load. */
export function useEditorExercises(
	draft: undefined | WorkoutEditorDraft,
	controller: ReturnType<typeof useWorkoutEditor>["controller"],
) {
	const query = useRyotQuery(editorExercisesQuery, {
		exerciseIds: [...new Set(draft?.occurrences.map(({ exerciseId }) => exerciseId) ?? [])].sort(),
	});
	const { data, isFetching } = query;
	const [picked, setPicked] = useState<readonly PickerExercise[]>([]);
	useEffect(() => {
		if (data !== undefined) {
			controller.setExerciseNames(data);
		}
	}, [controller, data]);
	const names = useMemo(
		() => new Map([...picked, ...(data ?? [])].map(({ id, name }) => [id, name])),
		[data, picked],
	);
	return {
		data,
		names,
		isError: query.isError,
		refetch: query.refetch,
		find: (exerciseId: string) => data?.find(({ id }) => id === exerciseId),
		findPicked: (exerciseId: string) => picked.find(({ id }) => id === exerciseId),
		addPicked: (chosen: readonly PickerExercise[]) =>
			setPicked((current) => [...current, ...chosen]),
		isUnavailable: (exerciseId: string) =>
			data !== undefined && !isFetching && !data.some(({ id }) => id === exerciseId),
		complete:
			!query.isPending &&
			!query.isError &&
			!isFetching &&
			draft?.occurrences.every(({ exerciseId }) => names.has(exerciseId)) !== false,
	};
}
