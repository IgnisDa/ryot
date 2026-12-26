import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	PreferencesGate,
	type Text,
	useFormatters,
	useNow,
	useRyotQuery,
	useT,
	useUserPreferences,
} from "@ryot-io/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { Card, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import { fitnessRoute } from "../../../shared/workout-editor-routes";
import { useActiveEditorDraft } from "../../exercise/active-draft";
import { ResumeBanner } from "../../home/launchpad";
import { buildStartChoices } from "../../home/model";
import { startChoicesQuery } from "../../home/queries";
import { useFitnessMessages } from "../../messages";

export default function FitnessStartWorkoutSection() {
	const preferences = useUserPreferences();
	// The skeletons here are as tall as a full card, so the sections below stay put.
	if (preferences.data === undefined && !preferences.isError) {
		return <Skeleton className="h-73 rounded-xl" />;
	}
	return (
		<PreferencesGate>{({ timeZone }) => <StartWorkout timeZone={timeZone} />}</PreferencesGate>
	);
}

function StartRow(props: {
	readonly icon: string;
	readonly name: string;
	readonly path: string;
	readonly detail: Text;
}) {
	return (
		<PluginLink
			to={fitnessRoute(props.path)}
			className="flex min-w-0 items-center gap-3 rounded-lg p-2 hover:bg-hover"
		>
			<span className="flex size-9 shrink-0 items-center justify-center rounded-pill bg-surface-2">
				<AppIcon name={props.icon} />
			</span>
			<span className="grid min-w-0">
				<span className="truncate text-body font-semibold text-text">{props.name}</span>
				<span className="truncate text-label text-text-muted">{props.detail}</span>
			</span>
		</PluginLink>
	);
}

function StartWorkout(props: { readonly timeZone: TimeZone }) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	const now = useNow(60_000);
	const draft = useActiveEditorDraft();
	const { data } = useRyotQuery(startChoicesQuery);
	if (draft !== undefined) {
		return <ResumeBanner now={now} draft={draft} timeZone={props.timeZone} />;
	}
	const choices =
		data === undefined
			? []
			: buildStartChoices(t, formatters, text, { ...data, now, timeZone: props.timeZone });
	return (
		<Card className="grid gap-1 p-2">
			{data === undefined ? <Skeleton className="h-55 rounded-lg" /> : null}
			{choices.map((choice) => (
				<StartRow
					key={choice.key}
					icon={choice.icon}
					name={choice.name}
					path={choice.path}
					detail={choice.detail}
				/>
			))}
			<StartRow
				icon="plus"
				path="/workouts/new"
				name={text("client.home.start-blank")}
				detail={text("client.home.start-blank-hint")}
			/>
		</Card>
	);
}
