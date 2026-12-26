import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import { type Text, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { buttonClassName, Card, ProgressBar } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import { fitnessRoute } from "../../shared/workout-editor-routes";
import { useMeasurementLogger } from "../measurements/measurement-logger";
import { summaryQuery } from "../measurements/queries";
import { useFitnessMessages } from "../messages";
import { LogMeasurementButton } from "./measurements-card";
import { setupSteps } from "./model";
import { homeTemplatesQuery } from "./queries";
import { goalPreferencesTarget, HomeCard, SavedViewLink } from "./section";

const importSources = ["hevy", "strong", "openscale"] as const;

export const importPage = { kind: "kernel-page", page: "import-data" } as const;

export function FirstRun(props: { readonly goalSet: boolean }) {
	return (
		<div className="flex min-w-0 flex-col gap-4">
			<Welcome />
			<div className="grid grid-cols-[repeat(auto-fit,minmax(320px,1fr))] gap-4">
				<SetupChecklist goalSet={props.goalSet} />
				<BringHistory />
			</div>
		</div>
	);
}

function Welcome() {
	const text = useFitnessMessages();
	return (
		<Card padding="lg">
			<section aria-labelledby="welcome-heading" className="flex max-w-xl flex-col gap-3">
				<h2 id="welcome-heading" className="text-heading font-semibold text-text">
					{text("client.home.welcome-title")}
				</h2>
				<p className="text-body text-text-muted">{text("client.home.welcome-body")}</p>
				<PluginLink
					to={fitnessRoute("/workouts/new")}
					className={clsx(buttonClassName("primary"), "self-start")}
				>
					{text("client.home.welcome-start")}
				</PluginLink>
			</section>
		</Card>
	);
}

function BringHistory() {
	const text = useFitnessMessages();
	return (
		<HomeCard
			hint={text("client.home.history-hint")}
			label={text("client.home.history-title")}
			title={text("client.home.history-title")}
		>
			<div className="flex flex-col divide-y divide-border">
				{importSources.map((source) => (
					<div key={source} className="flex min-w-0 flex-col py-2.5">
						<span className="text-body font-medium text-text">
							{text("client.home.import-label", { source })}
						</span>
						<span className="text-label text-text-muted">
							{text("client.home.import-description", { source })}
						</span>
					</div>
				))}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<PluginLink to={importPage} className={buttonClassName("secondary")}>
					{text("client.home.import-history")}
				</PluginLink>
				<SavedViewLink slug="all-exercises">{text("client.home.browse-exercises")}</SavedViewLink>
			</div>
		</HomeCard>
	);
}

function SetupChecklist(props: { readonly goalSet: boolean }) {
	const text = useFitnessMessages();
	const logger = useMeasurementLogger();
	const templates = useRyotQuery(homeTemplatesQuery);
	const metrics = useRyotQuery(summaryQuery);
	const steps = setupSteps(text, {
		goalSet: props.goalSet,
		hasTemplate: (templates.data?.templates.length ?? 0) > 0,
		hasReading: metrics.data?.some(({ readingCount }) => readingCount > 0) ?? false,
	});
	const done = steps.filter((step) => step.done).length;
	const action = (key: string, label: Text) => {
		if (key === "metric") {
			return <LogMeasurementButton label={label} measurement={logger} />;
		}
		const target = key === "goal" ? goalPreferencesTarget : fitnessRoute("/templates/new");
		return (
			<PluginLink to={target} className={buttonClassName("secondary", "sm")}>
				{label}
			</PluginLink>
		);
	};
	return (
		<HomeCard
			label={text("client.home.setup-title")}
			title={text("client.home.setup-title")}
			hint={text("client.home.setup-progress", { done, total: steps.length })}
		>
			<ProgressBar
				value={done}
				tone="success"
				max={steps.length}
				label={text("client.home.setup-progress-label")}
			/>
			<div className="flex flex-col divide-y divide-border">
				{steps.map((step) => (
					<div key={step.key} className="flex items-center gap-3 py-2.5">
						<span
							aria-hidden="true"
							className={clsx(
								"flex size-5 shrink-0 items-center justify-center rounded-full border",
								step.done ? "border-success bg-success text-success-ink" : "border-border-emphasis",
							)}
						>
							{step.done ? <AppIcon size="xs" name="check" /> : null}
						</span>
						<span className="flex min-w-0 flex-1 flex-col">
							<span
								className={clsx(
									"text-body font-medium",
									step.done ? "text-text-muted line-through" : "text-text",
								)}
							>
								{step.title}
							</span>
							{step.hint === undefined ? null : (
								<span className="text-label text-text-muted">{step.hint}</span>
							)}
						</span>
						{step.done ? null : action(step.key, step.action)}
					</div>
				))}
			</div>
		</HomeCard>
	);
}
