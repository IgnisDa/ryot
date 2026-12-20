import { usePluginLocation, useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import {
	collectManagedAssetLocators,
	ManagedAssetProvider,
	type RyotQueryResult,
	useDisplayText,
	useFormatters,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { Button, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import { useMemo } from "react";

import { countEquipmentOccurrences, countMuscleSets } from "../../../shared/fitness-metrics";
import type {
	WorkoutDetailComparison,
	WorkoutDetails,
} from "../../../shared/workout-details-recipes";
import type { WorkoutPreferenceSettings } from "../../../shared/workout-editor-preferences";
import { DisplayPreferences } from "../../display-preferences";
import { WorkoutMediaViewer } from "../../media-viewer";
import { useFitnessMessages } from "../../messages";
import { WorkoutProcessing } from "../../workout-processing";
import {
	buildExerciseGroups,
	buildTimeline,
	cardMuscleSources,
	summarizeWorkout,
} from "../../workout/details-model";
import { ExerciseGroups } from "../../workout/exercise-card";
import {
	WorkoutComment,
	WorkoutHeader,
	WorkoutSession,
	WorkoutSummaryRow,
} from "../../workout/overview";
import { workoutDetailsComparisonsQuery, workoutDetailsQuery } from "../../workout/queries";

export default function WorkoutDetailsPage() {
	const location = usePluginLocation();
	return location.kind === "entity" ? <WorkoutDetailsScreen entityId={location.entityId} /> : null;
}

export function WorkoutDetailsView(props: {
	readonly compact: boolean;
	readonly proAvailable: boolean;
	readonly workout: WorkoutDetails;
	readonly comparisons?: undefined | readonly WorkoutDetailComparison[];
	readonly settings: Pick<WorkoutPreferenceSettings, "unitSystem" | "energyUnit">;
}) {
	const displayText = useDisplayText();
	const formatters = useFormatters();
	const text = useFitnessMessages();
	const { compact, workout, comparisons } = props;
	const imperial = props.settings.unitSystem === "imperial";
	const view = useMemo(() => {
		const groups = buildExerciseGroups(workout, comparisons);
		const summary = summarizeWorkout(workout, groups);
		return {
			groups,
			summary,
			timeline: buildTimeline(workout, groups, summary.restSeconds),
			muscles: countMuscleSets(cardMuscleSources(groups), formatters.compareText).slice(0, 6),
			equipment: countEquipmentOccurrences(
				workout.taxonomy
					.filter(({ setCount }) => setCount > 0)
					.map(({ equipment }) => equipment.items),
				formatters.compareText,
			),
		};
	}, [formatters, workout, comparisons]);
	return (
		<ManagedAssetProvider
			assets={collectManagedAssetLocators(
				workout.exercises.items.map((exercise) => exercise.images?.[0]),
			)}
		>
			<div className={clsx("mx-auto flex w-full max-w-6xl flex-col", compact ? "gap-5" : "gap-7")}>
				<WorkoutHeader compact={compact} workout={workout} proAvailable={props.proAvailable} />
				<WorkoutSummaryRow
					compact={compact}
					workout={workout}
					imperial={imperial}
					summary={view.summary}
					energyUnit={props.settings.energyUnit}
				/>
				<WorkoutSession
					compact={compact}
					muscles={view.muscles}
					timeline={view.timeline}
					equipment={view.equipment}
				/>
				<WorkoutComment comment={workout.comment} />
				<WorkoutMediaViewer
					images={workout.images ?? []}
					videos={workout.videos ?? []}
					label={displayText(workout.name)}
				/>
				<section className="flex flex-col gap-4" aria-label={text("property.exercises")}>
					<div className="flex items-baseline justify-between">
						<h2 className="text-heading font-semibold text-text">{text("property.exercises")}</h2>
						<span className="text-body text-text-muted">
							{text("client.template.totals", {
								sets: view.summary.sets,
								exercises: view.summary.exercises,
							})}
						</span>
					</div>
					<ExerciseGroups
						compact={compact}
						imperial={imperial}
						groups={view.groups}
						workoutStartedAt={workout.startedAt}
					/>
				</section>
			</div>
		</ManagedAssetProvider>
	);
}

function WorkoutDetailsScreen(props: { readonly entityId: string }) {
	const { compact } = useRyotViewport();
	const result = useRyotQuery(workoutDetailsQuery, props);
	const comparisons = useRyotQuery(workoutDetailsComparisonsQuery, props);
	return (
		<WorkoutProcessing workoutId={props.entityId}>
			<PluginScreenFrame hideTitle title={result.data?.name ?? null}>
				<DisplayPreferences>
					{(context) => (
						<WorkoutDetailsBody
							result={result}
							compact={compact}
							proAvailable={context.pro}
							settings={context.settings}
							comparisons={comparisons.data}
						/>
					)}
				</DisplayPreferences>
			</PluginScreenFrame>
		</WorkoutProcessing>
	);
}

function WorkoutDetailsBody(props: {
	readonly compact: boolean;
	readonly proAvailable: boolean;
	readonly result: RyotQueryResult<null | WorkoutDetails>;
	readonly comparisons: undefined | readonly WorkoutDetailComparison[];
	readonly settings: Pick<WorkoutPreferenceSettings, "unitSystem" | "energyUnit">;
}) {
	const text = useFitnessMessages();
	const { result, compact } = props;
	const workout = result.data;
	if (workout !== undefined && workout !== null) {
		return (
			<WorkoutDetailsView
				compact={compact}
				workout={workout}
				settings={props.settings}
				comparisons={props.comparisons}
				proAvailable={props.proAvailable}
			/>
		);
	}
	if (result.isError) {
		return (
			<div className="flex flex-col items-start gap-3">
				<StatusMessage tone="error">{text("client.workout.load-failed")}</StatusMessage>
				<Button variant="secondary" onClick={result.refetch}>
					{text("common.action.try-again")}
				</Button>
			</div>
		);
	}
	return (
		<StatusMessage tone="pending">
			{workout === null ? text("client.workout.missing") : text("client.workout.loading")}
		</StatusMessage>
	);
}
