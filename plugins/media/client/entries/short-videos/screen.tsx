import {
	reportingRangeLabel,
	useEntitledRange,
	useEntitlementRecheck,
	usePageContext,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import { PreferencesGate, useNow, useRyotQuery, useT } from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { localDateOf, type ReportingRange, type TimeZone } from "@ryot-io/plugin-kit/schema";
import { Button, EmptyState, QueryStatus, Select } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { useRef, useState } from "react";

import { useMediaMessageBuilder, useMediaMessages } from "../../messages";
import { ShortVideoDays } from "../../short-videos/days";
import { ShortVideosDialog } from "../../short-videos/dialog";
import { shortVideoAppsQuery } from "../../short-videos/queries";
import { ShortVideoTrend } from "../../short-videos/trend";

const ranges = {
	all: { kind: "all-time" },
	month: { days: 30, kind: "rolling" },
	year: { days: 365, kind: "rolling" },
	quarter: { days: 90, kind: "rolling" },
} as const satisfies Record<string, ReportingRange>;
const rangeKeys = ["month", "quarter", "year", "all"] as const;

export default function ShortVideosPage() {
	return <PreferencesGate>{({ timeZone }) => <ShortVideos timeZone={timeZone} />}</PreferencesGate>;
}

function ShortVideos({ timeZone }: { readonly timeZone: TimeZone }) {
	const t = useT();
	const text = useMediaMessages();
	const message = useMediaMessageBuilder();
	const { view } = usePageContext();
	const { compact } = useRyotViewport();
	const today = localDateOf(useNow(60_000), timeZone);
	const apps = useRyotQuery(shortVideoAppsQuery);
	const logTrigger = useRef<HTMLButtonElement>(null);
	const [logging, setLogging] = useState(false);
	useEntitlementRecheck(apps.error);
	const { range, select, options } = useEntitledRange({
		free: "month",
		keys: rangeKeys,
		preferred: "month",
		rangeOf: (key) => ranges[key],
		label: (key) => t(reportingRangeLabel(ranges[key])),
	});
	const controls = (
		<div className={clsx("flex flex-wrap items-center gap-2.5", compact && "pb-4")}>
			<Select
				value={range}
				variant="compact"
				choices={options}
				onChange={select}
				label={text("short-videos.range")}
			/>
			<Button ref={logTrigger} onClick={() => setLogging(true)}>
				{text("short-videos.log")}
			</Button>
		</div>
	);
	return (
		<PluginScreenFrame
			titleIcon={view?.icon ?? "smartphone"}
			actions={compact ? undefined : controls}
			title={view ? view.name : message("saved-view.short-videos.name")}
		>
			{compact ? controls : null}
			<QueryStatus query={apps} onRetry={apps.refetch}>
				{(recorded) =>
					recorded.length === 0 ? (
						<EmptyState
							icon={<AppIcon name="smartphone" />}
							title={text("short-videos.empty-title")}
							description={text("short-videos.empty-description")}
						/>
					) : (
						<div className="flex min-w-0 flex-col gap-6">
							<ShortVideoTrend
								apps={recorded}
								period={{
									timeZone,
									selection: { grouping: "auto", comparison: "none", range: ranges[range] },
								}}
							/>
							<ShortVideoDays today={today} apps={recorded} />
						</div>
					)
				}
			</QueryStatus>
			{logging ? (
				<ShortVideosDialog
					today={today}
					apps={apps.data ?? []}
					triggerRef={logTrigger}
					onClose={() => setLogging(false)}
				/>
			) : null}
		</PluginScreenFrame>
	);
}
