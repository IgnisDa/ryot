import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PluginUserPreferences } from "@ryot-io/plugin-client-sdk";
import { usePeriodCaption } from "@ryot-io/plugin-client-sdk/plugin";
import { useFormatters, useRyotSchedule, useT } from "@ryot-io/plugin-client-sdk/react";
import { type ReportingSelection, resolveReportingSelection } from "@ryot-io/plugin-kit/schema";

/** What a report covers, in words: its period, the one it is compared with, and its time zone. */
export const useReportedPeriod = (
	selection: ReportingSelection,
	{ timeZone, weekStart }: Pick<PluginUserPreferences, "timeZone" | "weekStart">,
) => {
	const t = useT();
	const formatters = useFormatters();
	const schedule = useRyotSchedule();
	const periodCaption = usePeriodCaption();
	const now = schedule.now();
	const resolved = resolveReportingSelection(selection, { now, timeZone, weekStart });
	const zone = formatters
		.dateTime({ timeZone, timeZoneName: "long" })
		.formatToParts(now)
		.find(({ type }) => type === "timeZoneName")?.value;
	return {
		resolved,
		period: periodCaption(resolved.current),
		zone: t(kernelMessage("renderer.analytics.time-zone", { zone: zone ?? timeZone })),
		comparison:
			resolved.previous === null
				? null
				: t(
						kernelMessage("renderer.analytics.compared-with", {
							period: periodCaption(resolved.previous),
						}),
					),
	};
};
