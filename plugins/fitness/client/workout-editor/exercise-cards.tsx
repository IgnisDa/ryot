import {
	collectManagedAssetLocators,
	ManagedAssetProvider,
} from "@ryot-io/plugin-client-sdk/react";
import { MotionList } from "@ryot-io/plugin-ui-sdk";

import { useFitnessMessages } from "../messages";
import { ExerciseCard } from "./exercise-card";
import { occurrenceSegments, SupersetGroup } from "./superset-group";
import type { LoadedEditorProps } from "./use-editor-model";

export function ExerciseCards(props: LoadedEditorProps) {
	const text = useFitnessMessages();
	const { draft, editor } = props;
	return (
		<fieldset disabled={editor.status.locked} className="grid min-w-0 gap-3 border-0 p-0">
			<ManagedAssetProvider
				assets={collectManagedAssetLocators(
					(editor.exercises.data ?? []).map((exercise) => exercise.images?.[0]),
				)}
			>
				<MotionList className="grid gap-3">
					{occurrenceSegments(text, draft).map((segment) =>
						segment.group === undefined ? (
							segment.occurrences.map((occurrence) => (
								<ExerciseCard
									{...props}
									grouped={false}
									occurrence={occurrence}
									key={occurrence.clientId}
								/>
							))
						) : (
							<SupersetGroup
								name={segment.group.name}
								color={segment.group.color}
								count={segment.occurrences.length}
								key={`${segment.group.clientId}:${segment.occurrences[0]?.clientId}`}
							>
								{segment.occurrences.map((occurrence) => (
									<ExerciseCard
										{...props}
										grouped
										occurrence={occurrence}
										key={occurrence.clientId}
									/>
								))}
							</SupersetGroup>
						),
					)}
				</MotionList>
			</ManagedAssetProvider>
		</fieldset>
	);
}
