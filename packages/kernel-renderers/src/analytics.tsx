import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PluginUserPreferences } from "@ryot-io/plugin-client-sdk";
import {
	AnalyticsReport,
	AnalyticsSection,
	useAnalyticsSections,
	usePageContext,
	usePluginLocation,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import {
	ActiveScreenContext,
	joinMetadata,
	type Text,
	useEntitlement,
	useRyot,
	useT,
	useUserPreferences,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import {
	analyticsSectionKey,
	entitledReportingSelection,
	parseReportingSearch,
	reportingSearchParams,
	type ReportingSelection,
} from "@ryot-io/plugin-kit/schema";
import { EmptyState, QueryStatus, SegmentedControl } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useContext, useState } from "react";

import { AnalyticsControls } from "./analytics-controls";
import { useReportedPeriod } from "./analytics-period";

export default function AnalyticsPage() {
	const page = usePageContext();
	const isActiveScreen = useContext(ActiveScreenContext);
	const ryot = useRyot();
	const location = usePluginLocation();
	const t = useT();
	const sections = useAnalyticsSections();
	const preferences = useUserPreferences();
	const pro = useEntitlement("pro");
	const { compact, safeAreaBottom } = useRyotViewport();
	const [actionSlot, setActionSlot] = useState<null | HTMLElement>(null);
	const selection = entitledReportingSelection(
		parseReportingSearch(location.search),
		pro.data ?? [],
	);
	const selectionParams = reportingSearchParams(selection);
	const requested = new URLSearchParams(location.search).get("section");
	const active =
		sections.find((section) => analyticsSectionKey(section) === requested) ?? sections[0];
	const updateSelection = (next: ReportingSelection) =>
		ryot.navigation.pageSearch.push(reportingSearchParams(next));
	const sectionNav =
		active !== undefined && sections.length > 1 ? (
			<div className="max-w-full min-w-0 overflow-x-auto">
				<SegmentedControl
					value={analyticsSectionKey(active)}
					label={t(kernelMessage("renderer.analytics.sections"))}
					onChange={(key) => ryot.navigation.pageSearch.push({ section: key })}
					options={sections.map((section) => ({
						label: t(section.name),
						value: analyticsSectionKey(section),
						content: (
							<>
								<AppIcon name={section.icon} />
								{t(section.name)}
							</>
						),
					}))}
				/>
			</div>
		) : null;
	const content = ({ timeZone, weekStart }: PluginUserPreferences) =>
		active === undefined ? (
			<EmptyState
				icon={<AppIcon size="lg" name="chart-column" />}
				title={t(kernelMessage("renderer.analytics.empty-title"))}
				description={t(kernelMessage("renderer.analytics.empty-description"))}
			/>
		) : (
			<section className="min-w-0" aria-label={t(active.name)}>
				<SectionReport
					selection={selection}
					actionSlot={actionSlot}
					preferences={{ timeZone, weekStart }}
					key={JSON.stringify([analyticsSectionKey(active), selection, timeZone])}
					title={t(kernelMessage("renderer.analytics.report-title", { section: t(active.name) }))}
				>
					<AnalyticsSection
						timeZone={timeZone}
						registration={active}
						selection={selection}
						key={analyticsSectionKey(active)}
					/>
				</SectionReport>
			</section>
		);
	return (
		<PluginScreenFrame
			titleIcon={page.view?.icon ?? "chart-column"}
			title={page.view ? page.view.name : kernelMessage("definition.saved-view.analytics")}
		>
			<div
				style={{ paddingBottom: safeAreaBottom + 48 }}
				className="mx-auto grid w-full max-w-5xl gap-5 p-4"
			>
				<QueryStatus query={preferences} onRetry={preferences.refetch}>
					{({ timeZone, weekStart }) => (
						<AnalyticsControls
							compact={compact}
							timeZone={timeZone}
							leading={sectionNav}
							weekStart={weekStart}
							selection={selection}
							actionRef={setActionSlot}
							onSelectionChange={updateSelection}
							key={Object.values(selectionParams).join("|")}
						/>
					)}
				</QueryStatus>
				{isActiveScreen && preferences.data !== undefined ? content(preferences.data) : null}
			</div>
		</PluginScreenFrame>
	);
}

function SectionReport(props: {
	readonly title: Text;
	readonly children: ReactNode;
	readonly selection: ReportingSelection;
	readonly actionSlot: null | HTMLElement;
	readonly preferences: Pick<PluginUserPreferences, "timeZone" | "weekStart">;
}) {
	const t = useT();
	const { zone, period, comparison } = useReportedPeriod(props.selection, props.preferences);
	return (
		<AnalyticsReport
			title={props.title}
			actionSlot={props.actionSlot}
			subtitle={joinMetadata(t, [period, ...(comparison === null ? [] : [comparison]), zone])}
		>
			{props.children}
		</AnalyticsReport>
	);
}
