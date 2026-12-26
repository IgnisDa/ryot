import { useLocalMessage } from "@ryot-io/plugin-client-sdk/react";
import { ProgressBar } from "@ryot-io/plugin-ui-sdk";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaMessages } from "../messages";
import type { MediaEpisodicCoverageRow } from "./episodic-activity-state";

export function MediaEpisodicCoverageStrip(props: {
	readonly rows: readonly MediaEpisodicCoverageRow[];
}) {
	const text = useMediaMessages();
	if (props.rows.length === 0) {
		return null;
	}
	return (
		<div className="flex flex-col gap-2.5">
			<p className="text-label font-semibold text-text-muted">{text("primitives.progress")}</p>
			<div className="flex flex-col gap-2">
				{props.rows.map((row) => (
					<MediaEpisodicCoverageBar row={row} key={row.key} />
				))}
			</div>
		</div>
	);
}

function MediaEpisodicCoverageBar(props: { readonly row: MediaEpisodicCoverageRow }) {
	const { row } = props;
	const text = useMediaMessages();
	const local = useLocalMessage(PLUGIN_PACKAGE_ID);
	const label = local(row.label);
	const ratio = text("coverage.ratio", { watched: row.watched, total: row.total ?? 0 });
	return (
		<div className="flex h-4 items-center gap-3">
			<p className="w-16 text-micro text-text-muted">{label}</p>
			<ProgressBar
				max={100}
				label={label}
				valueText={ratio}
				value={row.percent ?? 0}
				className="min-w-0 flex-1"
				tone={row.watched === row.total ? "success" : "accent"}
			/>
			<p className="w-14 text-right text-micro text-text-muted tabular-nums">{ratio}</p>
		</div>
	);
}
