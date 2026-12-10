import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import { useFormatters, useRyotQuery, useT } from "@ryot-io/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { buttonClassName, Card } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import { fitnessRoute } from "../../shared/workout-editor-routes";
import { useFitnessMessages } from "../messages";
import { buildTemplateCards } from "./model";
import { homeTemplatesQuery } from "./queries";
import { Chips, HomeSection, QueryBody, SavedViewLink } from "./section";

export function TemplatesSection(props: { readonly now: Date; readonly timeZone: TimeZone }) {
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
					<div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
						{buildTemplateCards(t, formatters, text, { ...data, ...props }).map(
							(template, index) => (
								<Card key={template.id} className="flex min-w-0 flex-col gap-2">
									<div className="flex items-baseline justify-between gap-2">
										<h3 className="truncate text-body font-semibold text-text">{template.name}</h3>
										<span
											className={clsx(
												"shrink-0 text-label text-text-muted",
												index === 0 && "font-semibold text-accent-text",
											)}
										>
											{template.last}
										</span>
									</div>
									<span className="text-label text-text-muted">{template.meta}</span>
									<Chips names={template.chips} more={template.moreChips} />
									<PluginLink
										to={fitnessRoute(`/templates/${encodeURIComponent(template.id)}/start`)}
										className={clsx(buttonClassName("secondary", "sm"), "mt-auto self-start")}
										aria-label={text("client.home.template-start-label", { name: template.name })}
									>
										<AppIcon name="play" />
										{text("client.home.template-start")}
									</PluginLink>
								</Card>
							),
						)}
						<PluginLink
							to={fitnessRoute("/templates/new")}
							className="flex min-h-32 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border-emphasis text-label font-medium text-text-muted"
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
