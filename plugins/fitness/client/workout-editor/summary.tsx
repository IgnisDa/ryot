import { type Text, useFormatters } from "@ryot-io/plugin-client-sdk/react";
import { formatClock, MetricGrid } from "@ryot-io/plugin-ui-sdk";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import { includedWorkoutOccurrences } from "../../shared/workout-editor-transformations";
import {
	kilogramsToPounds,
	kilometersToMiles,
	milesToKilometers,
	poundsToKilograms,
} from "../../shared/workout-units";
import { useFitnessMessages } from "../messages";
import { formatUnitValue } from "../workout/format";
import { isTemplateDraft } from "./draft-ops";
import { activeDurationSeconds } from "./timers";

const quantity = (text: string | undefined) =>
	text !== undefined && text.trim() !== "" && Number.isFinite(Number(text)) && Number(text) >= 0
		? Number(text)
		: 0;

export function EditorStats(props: {
	readonly now: number;
	readonly compact: boolean;
	readonly imperial: boolean;
	readonly showActiveTime: boolean;
	readonly draft: WorkoutEditorDraft;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { draft } = props;
	const included = includedWorkoutOccurrences(draft);
	let volumeKg = 0;
	let reps = 0;
	for (const { sets, occurrence } of included) {
		for (const set of sets) {
			reps += quantity(set.reps);
			const weight = quantity(set.weight);
			volumeKg +=
				quantity(set.reps) *
				(occurrence.display?.weightUnit === "lb" ? poundsToKilograms(weight) : weight);
		}
	}
	const distanceKm = included.reduce(
		(total, { sets, occurrence }) =>
			total +
			sets.reduce(
				(sum, set) =>
					sum +
					(occurrence.display?.distanceUnit === "mi"
						? milesToKilometers(quantity(set.distance))
						: quantity(set.distance)),
				0,
			),
		0,
	);
	const active = activeDurationSeconds(draft, props.now);
	const template = isTemplateDraft(draft);
	const total = draft.occurrences.reduce((count, { sets }) => count + sets.length, 0);
	const done = included.reduce((count, { sets }) => count + sets.length, 0);
	const stats: { readonly label: Text; readonly value: string }[] = template
		? [
				{ label: text("property.exercises"), value: String(draft.occurrences.length) },
				{ value: String(total), label: text("client.editor.stat.planned-sets") },
			]
		: [
				...(props.showActiveTime
					? [
							{
								label: text("client.workout.active-duration"),
								value:
									active === undefined ? text("client.editor.stat.unknown") : formatClock(active),
							},
						]
					: []),
				{ label: text("property.sets"), value: text("client.wsheets.fraction", { done, total }) },
				{
					label: text("property.volume"),
					value: formatUnitValue(
						formatters,
						props.imperial ? kilogramsToPounds(volumeKg) : volumeKg,
						props.imperial ? "lb" : "kg",
						{ maximumFractionDigits: 1 },
					),
				},
				{ label: text("property.reps"), value: formatters.number().format(reps) },
				...(distanceKm > 0
					? [
							{
								label: text("property.distance"),
								value: formatUnitValue(
									formatters,
									props.imperial ? kilometersToMiles(distanceKm) : distanceKm,
									props.imperial ? "mi" : "km",
								),
							},
						]
					: []),
			];
	return (
		<MetricGrid
			variant="plain"
			compact={props.compact}
			metrics={stats.map(({ label, value }) => ({ label, key: label, text: value }))}
		/>
	);
}
