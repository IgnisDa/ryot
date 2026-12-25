import {
	type AnalyticsSectionProps,
	PluginLink,
	useDrillRequest,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import { usePluginUserSettings, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	buttonClassName,
	EmptyState,
	QueryStatus,
	ReportProvider,
	StatusMessage,
	Tabs,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useState } from "react";

import { WorkoutPreferenceSettingsSchema } from "../../../shared/workout-editor-preferences";
import { fitnessRoute } from "../../../shared/workout-editor-routes";
import { AnalyticsMeasurements } from "../../analytics/measurements";
import { fitnessRecordedQuery } from "../../analytics/queries";
import { AnalyticsRankings } from "../../analytics/rankings";
import type {
	AnalyticsDisplayPreferences,
	AnalyticsScope,
	WorkoutDrillRequest,
} from "../../analytics/reporting-model";
import { AnalyticsSummary } from "../../analytics/summary";
import { AnalyticsWorkoutDrill } from "../../analytics/workout-drill";
import { AnalyticsWorkouts } from "../../analytics/workouts";
import { importPage } from "../../home/first-run";
import { useFitnessMessages } from "../../messages";

const decodeWorkoutPreferences = Schema.decodeUnknownResult(WorkoutPreferenceSettingsSchema);

export default function FitnessAnalyticsSection(props: AnalyticsSectionProps) {
	const text = useFitnessMessages();
	const settings = usePluginUserSettings(props.reference.pluginId);
	const { compact } = useRyotViewport();
	const recorded = useRyotQuery(fitnessRecordedQuery);
	if (recorded.data === false) {
		return <NothingRecorded />;
	}
	return (
		<QueryStatus query={settings} onRetry={settings.refetch}>
			{(data) => {
				const decoded = decodeWorkoutPreferences(data);
				if (decoded._tag === "Failure") {
					return (
						<StatusMessage
							tone="error"
							action={{ onClick: settings.refetch, label: text("common.action.try-again") }}
						>
							{text("client.analytics.section.preferences-invalid")}
						</StatusMessage>
					);
				}
				const preferences: AnalyticsDisplayPreferences = {
					unitSystem: decoded.success.unitSystem,
					energyUnit: decoded.success.energyUnit,
				};
				return <AnalyticsContent scope={props} compact={compact} preferences={preferences} />;
			}}
		</QueryStatus>
	);
}

function NothingRecorded() {
	const text = useFitnessMessages();
	return (
		<ReportProvider report={null}>
			<EmptyState
				icon={<AppIcon size="lg" name="chart-column" />}
				title={text("client.analytics.section.empty-title")}
				action={
					<>
						<PluginLink to={fitnessRoute("/workouts/new")} className={buttonClassName("primary")}>
							{text("client.workouts.start")}
						</PluginLink>
						<PluginLink to={importPage} className={buttonClassName("secondary")}>
							{text("client.home.import-history")}
						</PluginLink>
					</>
				}
			/>
		</ReportProvider>
	);
}

function AnalyticsContent(props: {
	readonly compact: boolean;
	readonly scope: AnalyticsScope;
	readonly preferences: AnalyticsDisplayPreferences;
}) {
	const text = useFitnessMessages();
	const [tab, setTab] = useState<"workouts" | "rankings" | "measurements">("workouts");
	const [request, setRequest] = useDrillRequest<WorkoutDrillRequest>(props.scope);
	let panel: ReactNode;
	if (tab === "workouts") {
		panel = (
			<AnalyticsWorkouts
				scope={props.scope}
				compact={props.compact}
				onOpenWorkouts={setRequest}
				preferences={props.preferences}
			/>
		);
	} else if (tab === "rankings") {
		panel = (
			<AnalyticsRankings scope={props.scope} compact={props.compact} onOpenWorkouts={setRequest} />
		);
	} else {
		panel = <AnalyticsMeasurements scope={props.scope} compact={props.compact} />;
	}

	return (
		<div className={props.compact ? "grid min-w-0 gap-4" : "grid min-w-0 gap-6"}>
			<AnalyticsSummary
				scope={props.scope}
				compact={props.compact}
				preferences={props.preferences}
			/>
			<Tabs
				value={tab}
				onChange={setTab}
				className={props.compact ? "gap-4" : "gap-6"}
				label={text("client.analytics.section.tabs-label")}
				options={[
					{ value: "workouts", label: text("client.workouts.title") },
					{ value: "rankings", label: text("client.analytics.section.tab-rankings") },
					{ value: "measurements", label: text("client.measurements.title") },
				]}
			>
				{panel}
			</Tabs>
			{request === null ? null : (
				<AnalyticsWorkoutDrill
					request={request}
					scope={props.scope}
					compact={props.compact}
					preferences={props.preferences}
					onClose={() => setRequest(null)}
				/>
			)}
		</div>
	);
}
