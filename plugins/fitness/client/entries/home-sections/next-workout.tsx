import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	PreferencesGate,
	useFormatters,
	useRyot,
	useRyotQuery,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { Button, buttonClassName, Card } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import { fitnessRoute } from "../../../shared/workout-editor-routes";
import { useActiveEditorDraft } from "../../exercise/active-draft";
import { ResumeBanner } from "../../home/launchpad";
import { buildTemplateCards } from "../../home/model";
import { homeTemplatesQuery } from "../../home/queries";
import { Chips, QueryBody } from "../../home/section";
import { useFitnessMessages } from "../../messages";
import { usePageNow } from "../../use-page-now";

export default function FitnessNextWorkoutSection() {
	return <PreferencesGate>{({ timeZone }) => <NextWorkout timeZone={timeZone} />}</PreferencesGate>;
}

function NextWorkout(props: { readonly timeZone: TimeZone }) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	const client = useRyot();
	const now = usePageNow();
	const draft = useActiveEditorDraft();
	const result = useRyotQuery(homeTemplatesQuery);
	if (draft !== undefined) {
		return <ResumeBanner now={now} draft={draft} timeZone={props.timeZone} />;
	}
	return (
		<QueryBody result={result} noun="templates">
			{(data) => {
				const [template] = buildTemplateCards(t, formatters, text, {
					...data,
					now,
					timeZone: props.timeZone,
				});
				if (template === undefined) {
					return (
						<Card className="flex flex-wrap items-center justify-between gap-3 font-ui">
							<p className="text-label text-text-muted">{text("client.home.next-workout-empty")}</p>
							<Button onClick={() => client.navigation.push(fitnessRoute("/workouts/new"))}>
								<AppIcon name="plus" />
								{text("client.home.start-empty")}
							</Button>
						</Card>
					);
				}
				return (
					<Card className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 font-ui">
						<div className="flex items-baseline justify-between gap-2">
							<h3 className="truncate text-body font-semibold text-text">{template.name}</h3>
							<span className="shrink-0 text-label text-text-muted">{template.last}</span>
						</div>
						<span className="text-label text-text-muted">{template.meta}</span>
						<Chips names={template.chips} more={template.moreChips} />
						<PluginLink
							to={fitnessRoute(`/templates/${encodeURIComponent(template.id)}/start`)}
							aria-label={text("client.home.template-start-label", { name: template.name })}
							className={clsx(buttonClassName("primary"), "col-start-2 row-span-3 row-start-1")}
						>
							<AppIcon name="play" />
							{text("client.home.template-start")}
						</PluginLink>
					</Card>
				);
			}}
		</QueryBody>
	);
}
