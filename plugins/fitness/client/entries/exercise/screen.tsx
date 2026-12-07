import { usePluginLocation, useRyotViewport } from "@ryot-app/plugin-client-sdk/plugin";
import {
	collectManagedAssetLocators,
	createRyotQuery,
	ManagedAssetProvider,
	PreferencesGate,
	type RyotQueryResult,
	useFormatters,
	useRyotQuery,
} from "@ryot-app/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-app/plugin-client-sdk/screen";
import type { RatingScale, TimeZone } from "@ryot-app/plugin-kit/schema";
import { Button, StatusMessage } from "@ryot-app/plugin-ui-sdk";
import clsx from "clsx";
import { useMemo, useState } from "react";

import {
	type ExerciseDetails,
	exerciseDetailsRecipe,
} from "../../../shared/exercise-details-recipes";
import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { useActiveEditorDraft } from "../../exercise/active-draft";
import { dedupeWorkoutNotes, type ExerciseRecord } from "../../exercise/details-model";
import { HistorySection, RecentSessions } from "../../exercise/history";
import { NotesSection } from "../../exercise/notes";
import { ExerciseHeader, ExerciseOverview, Instructions } from "../../exercise/overview";
import { useFitnessMessages } from "../../messages";
import { WorkoutProcessing } from "../../workout-processing";

const exerciseDetailsQuery = createRyotQuery<
	{ readonly entityId: string; readonly timeZone: TimeZone },
	ExerciseDetails
>(
	({ input, client }) =>
		client.data.query(
			exerciseDetailsRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
			{ exerciseId: input.entityId },
		),
	{ entityWatch: ({ input }) => ({ visible: [], foreground: [input.entityId] }) },
);

export default function ExerciseDetailsPage() {
	const location = usePluginLocation();
	return location.kind === "entity" ? (
		<PreferencesGate>
			{({ timeZone, ratingScale }) => (
				<ExerciseDetailsScreen
					timeZone={timeZone}
					ratingScale={ratingScale}
					entityId={location.entityId}
				/>
			)}
		</PreferencesGate>
	) : null;
}

export function ExerciseDetailsView(props: {
	readonly now: Date;
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly onChanged: () => void;
	readonly ratingScale: RatingScale;
	readonly details: ExerciseDetails;
	readonly exercise: ExerciseRecord;
}) {
	const { now, compact, details, exercise, timeZone, onChanged } = props;
	const draft = useActiveEditorDraft();
	const formatters = useFormatters();
	const [reviewRequest, setReviewRequest] = useState(0);
	const workoutNotes = useMemo(
		() => dedupeWorkoutNotes(details.setNotes, details.workoutNotes, formatters.compareText),
		[details.setNotes, details.workoutNotes, formatters],
	);
	const performed = details.totals.sets > 0;
	const instructions = <Instructions exercise={exercise} />;
	const notes = (
		<NotesSection
			notes={details.notes}
			exerciseId={exercise.id}
			workoutNotes={workoutNotes}
			focusRequest={reviewRequest}
			ratingScale={props.ratingScale}
		/>
	);
	return (
		<ManagedAssetProvider assets={collectManagedAssetLocators(exercise.images ?? [])}>
			<div className={clsx("mx-auto flex w-full max-w-6xl flex-col", compact ? "gap-5" : "gap-8")}>
				<ExerciseHeader
					draft={draft}
					compact={compact}
					exercise={exercise}
					onChanged={onChanged}
					onPostReview={() => setReviewRequest((request) => request + 1)}
				/>
				<ExerciseOverview compact={compact} exercise={exercise} />
				{performed ? null : instructions}
				<HistorySection
					now={now}
					compact={compact}
					details={details}
					exercise={exercise}
					timeZone={timeZone}
				/>
				{performed ? <RecentSessions compact={compact} details={details} /> : null}
				{performed ? (
					<div className={clsx("grid gap-5", !compact && "lg:grid-cols-2 lg:items-start")}>
						{instructions}
						{notes}
					</div>
				) : (
					notes
				)}
			</div>
		</ManagedAssetProvider>
	);
}

function ExerciseDetailsScreen(props: {
	readonly entityId: string;
	readonly timeZone: TimeZone;
	readonly ratingScale: RatingScale;
}) {
	const { compact } = useRyotViewport();
	const { timeZone } = props;
	const result = useRyotQuery(exerciseDetailsQuery, { timeZone, entityId: props.entityId });
	return (
		<WorkoutProcessing exerciseId={props.entityId}>
			<PluginScreenFrame hideTitle title={result.data?.exercise?.name ?? null}>
				<ExerciseDetailsBody
					result={result}
					compact={compact}
					timeZone={timeZone}
					ratingScale={props.ratingScale}
				/>
			</PluginScreenFrame>
		</WorkoutProcessing>
	);
}

function ExerciseDetailsBody(props: {
	readonly compact: boolean;
	readonly timeZone: TimeZone;
	readonly ratingScale: RatingScale;
	readonly result: RyotQueryResult<ExerciseDetails>;
}) {
	const text = useFitnessMessages();
	const { result, compact, timeZone } = props;
	const [now] = useState(() => new Date());
	const details = result.data;
	if (details?.exercise !== undefined && details.exercise !== null) {
		return (
			<ExerciseDetailsView
				now={now}
				compact={compact}
				details={details}
				timeZone={timeZone}
				onChanged={result.refetch}
				exercise={details.exercise}
				ratingScale={props.ratingScale}
			/>
		);
	}
	if (result.isError) {
		return (
			<div className="flex flex-col items-start gap-3 font-ui">
				<StatusMessage tone="error">{text("client.exercise.load-failed")}</StatusMessage>
				<Button variant="secondary" onClick={result.refetch}>
					{text("common.action.try-again")}
				</Button>
			</div>
		);
	}
	return (
		<StatusMessage tone="pending" className="font-ui">
			{details === undefined ? text("client.exercise.loading") : text("client.exercise.missing")}
		</StatusMessage>
	);
}
