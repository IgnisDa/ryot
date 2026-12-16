import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import { useFormatters, useRyotQuery, useT } from "@ryot-io/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { RowGroup } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";

import { useFitnessMessages } from "../messages";
import { ProcessingNote } from "../workout-processing";
import {
	buildMuscleTiles,
	buildPersonalBests,
	type MuscleBand,
	muscleBands,
	RECENT_DAYS,
} from "./model";
import { muscleActivityQuery, recentPersonalBestsQuery } from "./queries";
import { HomeSection, QueryBody } from "./section";

const bandClasses: Readonly<Record<MuscleBand, string>> = {
	cold: "bg-surface-2 text-text",
	fresh: "bg-chart-seq-3 text-text",
	stale: "bg-chart-seq-2 text-text",
	recent: "bg-chart-seq-5 text-accent-ink",
};

export function MusclesSection(props: { readonly now: number; readonly timeZone: TimeZone }) {
	const text = useFitnessMessages();
	const { now, timeZone } = props;
	const result = useRyotQuery(muscleActivityQuery, { timeZone });
	return (
		<HomeSection
			id="muscles-heading"
			title={text("browse.field.muscles")}
			hint={text("client.home.muscles-hint")}
			link={
				<span aria-hidden="true" className="flex items-center gap-1.5 text-micro text-text-muted">
					{text("client.home.muscles-longer-ago")}
					{muscleBands.map((band) => (
						<span key={band} className={clsx("size-3 rounded-xs", bandClasses[band])} />
					))}
					{text("client.home.muscles-recent")}
				</span>
			}
		>
			<QueryBody result={result} noun="muscle_activity">
				{(activity) => (
					<>
						<div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2">
							{buildMuscleTiles(text, activity, now, timeZone).map((tile) => (
								<div
									key={tile.id}
									className={clsx(
										"flex flex-col gap-0.5 rounded-lg px-3 py-2",
										bandClasses[tile.band],
									)}
								>
									<span className="truncate text-label font-medium">{tile.name}</span>
									<span className="text-heading font-semibold tabular-nums">{tile.days}</span>
									<span className="text-micro opacity-80">{tile.sets}</span>
								</div>
							))}
						</div>
						<p className="text-label text-text-muted">{text("client.home.muscles-note")}</p>
					</>
				)}
			</QueryBody>
		</HomeSection>
	);
}

export function PersonalBestsSection(props: {
	readonly now: number;
	readonly imperial: boolean;
	readonly timeZone: TimeZone;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	const { now, imperial, timeZone } = props;
	const result = useRyotQuery(recentPersonalBestsQuery, { timeZone });
	return (
		<HomeSection
			id="prs-heading"
			title={text("client.home.prs-title")}
			hint={
				result.data === undefined
					? undefined
					: text("client.home.prs-hint", { days: RECENT_DAYS, count: result.data.recentCount })
			}
		>
			<ProcessingNote />
			<QueryBody result={result} noun="personal_bests">
				{(data) =>
					data.items.length === 0 ? (
						<p className="text-label text-text-muted">{text("client.home.prs-empty")}</p>
					) : (
						<RowGroup>
							{buildPersonalBests(t, formatters, text, {
								now,
								imperial,
								timeZone,
								items: data.items,
							}).map((row) => (
								<PluginLink
									key={row.id}
									to={{ kind: "entity", entityId: row.exerciseId }}
									className="flex items-center justify-between gap-3 px-4 py-3"
								>
									<span className="flex min-w-0 flex-col">
										<span className="truncate text-body font-medium text-text">{row.name}</span>
										<span className="text-label text-text-muted">
											{text("client.home.pr-detail", { when: row.when, records: row.badge })}
										</span>
									</span>
									<span className="shrink-0 text-body font-semibold text-text tabular-nums">
										{row.value}
									</span>
								</PluginLink>
							))}
						</RowGroup>
					)
				}
			</QueryBody>
		</HomeSection>
	);
}
