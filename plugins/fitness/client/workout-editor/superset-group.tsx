import { MotionList } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

import type {
	WorkoutEditorDraft,
	WorkoutEditorOccurrence,
} from "../../shared/workout-editor-draft";
import { supersetName } from "../group-colors";
import { type FitnessText, useFitnessMessages } from "../messages";
import { SupersetRail } from "../superset-rail";
import { supersetOf } from "./draft-ops";

type Superset = WorkoutEditorDraft["supersets"][number];

type OccurrenceSegment = {
	readonly occurrences: WorkoutEditorOccurrence[];
	readonly group: undefined | (Superset & { readonly name: string });
};

export const supersetNames = (text: FitnessText, draft: WorkoutEditorDraft) => {
	const names = new Map<string, string>();
	for (const occurrence of draft.occurrences) {
		const group = supersetOf(draft, occurrence.clientId);
		if (group !== undefined && !names.has(group.clientId)) {
			names.set(group.clientId, supersetName(text, names.size));
		}
	}
	return names;
};

export const occurrenceSegments = (text: FitnessText, draft: WorkoutEditorDraft) => {
	const names = supersetNames(text, draft);
	const segments: OccurrenceSegment[] = [];
	for (const occurrence of draft.occurrences) {
		const group = supersetOf(draft, occurrence.clientId);
		const last = segments.at(-1);
		if (group !== undefined && last?.group?.clientId === group.clientId) {
			last.occurrences.push(occurrence);
		} else {
			segments.push({
				occurrences: [occurrence],
				group:
					group === undefined ? undefined : { ...group, name: names.get(group.clientId) ?? "" },
			});
		}
	}
	return segments;
};

export function SupersetGroup(props: {
	readonly name: string;
	readonly color: string;
	readonly count: number;
	readonly children: ReactNode;
}) {
	const text = useFitnessMessages();
	return (
		<SupersetRail
			name={props.name}
			color={props.color}
			note={text("client.superset.group-note", { count: props.count })}
		>
			<MotionList className="grid gap-2">{props.children}</MotionList>
		</SupersetRail>
	);
}
