import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import { useFormatters, useRyotQuery, useT } from "@ryot-io/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { buttonClassName } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import { fitnessRoute } from "../../shared/workout-editor-routes";
import { useFitnessMessages } from "../messages";
import { buildTemplateCards } from "./model";
import { homeTemplatesQuery } from "./queries";
import { HomeSection, MuscleList, QueryBody, SavedViewLink } from "./section";

export function TemplatesSection(props: { readonly now: number; readonly timeZone: TimeZone }) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	const result = useRyotQuery(homeTemplatesQuery);
	return (
		<HomeSection
			id="templates-heading"
			hint={text("client.home.templates-hint")}
			title={text("client.home.templates-title")}
			link={
				<SavedViewLink slug="all-workout-templates">
					{text("client.home.templates-all")}
				</SavedViewLink>
			}
		>
			<QueryBody result={result} noun="templates">
				{(data) => (
					<div className="grid divide-y divide-border">
						{buildTemplateCards(t, formatters, text, { ...data, ...props }).map((template) => (
							<div
								key={template.id}
								className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-3"
							>
								<div className="flex items-baseline justify-between gap-2">
									<h3 className="truncate text-body font-semibold text-text">{template.name}</h3>
									<span className="shrink-0 text-label text-text-muted">{template.last}</span>
								</div>
								<span className="text-label text-text-muted">{template.meta}</span>
								<MuscleList names={template.muscles} more={template.moreMuscles} />
								<PluginLink
									to={fitnessRoute(`/templates/${encodeURIComponent(template.id)}/start`)}
									aria-label={text("client.home.template-start-label", { name: template.name })}
									className={clsx(
										buttonClassName("secondary", "sm"),
										"col-start-2 row-start-1 row-span-3",
									)}
								>
									<AppIcon name="play" />
									{text("client.home.template-start")}
								</PluginLink>
							</div>
						))}
						<PluginLink
							to={fitnessRoute("/templates/new")}
							className="flex min-h-12 items-center gap-2 text-label font-medium text-accent-text"
						>
							<AppIcon size="lg" name="plus" />
							<span>{text("client.home.setup.template-action")}</span>
						</PluginLink>
					</div>
				)}
			</QueryBody>
		</HomeSection>
	);
}
