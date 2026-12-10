import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	type RyotQueryResult,
	type Text,
	usePluginIdentity,
} from "@ryot-io/plugin-client-sdk/react";
import { Badge, Button, buttonClassName, Card, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { cardHeadingClass } from "../exercise/styles";
import { useFitnessMessages } from "../messages";

export const goalPreferencesTarget = {
	kind: "plugin-preferences",
	packageId: PLUGIN_PACKAGE_ID,
} as const;

type HomeNoun =
	| "templates"
	| "weekly_goal"
	| "measurements"
	| "your_workouts"
	| "personal_bests"
	| "muscle_activity";

export function SavedViewLink(props: { readonly slug: string; readonly children: ReactNode }) {
	const identity = usePluginIdentity(PLUGIN_PACKAGE_ID);
	return (
		<PluginLink
			className={buttonClassName("link")}
			to={{
				kind: "saved-view",
				reference: { kind: "plugin", slug: props.slug, pluginId: identity.pluginId },
			}}
		>
			{props.children}
		</PluginLink>
	);
}

export function HomeSection(props: {
	readonly id: string;
	readonly title: Text;
	readonly hint?: ReactNode;
	readonly link?: ReactNode;
	readonly children: ReactNode;
}) {
	return (
		<section aria-labelledby={props.id} className="flex min-w-0 flex-col gap-3 font-ui">
			<SectionHeader id={props.id} hint={props.hint} link={props.link} title={props.title} />
			{props.children}
		</section>
	);
}

export function Chips(props: { readonly more: number; readonly names: readonly string[] }) {
	const text = useFitnessMessages();
	return (
		<div className="flex flex-wrap gap-1.5">
			{props.names.map((name) => (
				<Badge key={name} variant="neutral">
					{name}
				</Badge>
			))}
			{props.more > 0 ? (
				<Badge variant="neutral">{text("client.format.more-count", { count: props.more })}</Badge>
			) : null}
		</div>
	);
}

export function HomeCard(props: {
	readonly title: Text;
	readonly label: Text;
	readonly hint?: ReactNode;
	readonly link?: ReactNode;
	readonly className?: string;
	readonly children: ReactNode;
}) {
	return (
		<Card className={props.className}>
			<section aria-label={props.label} className="flex min-w-0 flex-col gap-3 font-ui">
				<SectionHeader hint={props.hint} link={props.link} title={props.title} />
				{props.children}
			</section>
		</Card>
	);
}

export function QueryBody<A>(props: {
	readonly noun: HomeNoun;
	readonly result: RyotQueryResult<A>;
	readonly children: (data: A) => ReactNode;
}) {
	const text = useFitnessMessages();
	const { result } = props;
	if (result.data !== undefined) {
		return props.children(result.data);
	}
	if (result.isError) {
		return (
			<div className="flex flex-col items-start gap-3">
				<StatusMessage tone="error">
					{text("client.home.load-failed", { noun: props.noun })}
				</StatusMessage>
				<Button variant="secondary" onClick={result.refetch}>
					{text("common.action.try-again")}
				</Button>
			</div>
		);
	}
	return (
		<StatusMessage tone="pending">
			{text("client.home.loading", { noun: props.noun })}
		</StatusMessage>
	);
}

function SectionHeader(props: {
	readonly title: Text;
	readonly hint?: ReactNode;
	readonly link?: ReactNode;
	readonly id?: string | undefined;
}) {
	return (
		<div className="flex items-baseline justify-between gap-3">
			<div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
				<h2 id={props.id} className={cardHeadingClass}>
					{props.title}
				</h2>
				{props.hint === undefined ? null : (
					<span className="text-label text-text-muted">{props.hint}</span>
				)}
			</div>
			{props.link}
		</div>
	);
}
