import { useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { IconButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useId, useState } from "react";

import {
	fitView,
	isVisible,
	MapMark,
	type MapPoint,
	MapSurface,
	MAX_ZOOM,
	overlayPosition,
	project,
	visibleWidth,
} from "./map-surface";

export type JournalMapPoint = {
	readonly id: string;
	readonly name: string;
	readonly latitude: number;
	readonly longitude: number;
};

type Placed = JournalMapPoint & { readonly at: MapPoint };
type Cluster = { readonly at: MapPoint; readonly points: readonly Placed[] };

const FIT_ZOOM = 16;
const CLUSTER_SHARE = 0.05;

const pointsKey = (points: readonly JournalMapPoint[]) =>
	points.map(({ id, latitude, longitude }) => `${id}:${latitude}:${longitude}`).join("|");

const cluster = (points: readonly Placed[], radius: number) => {
	const clusters: { at: MapPoint; points: Placed[] }[] = [];
	for (const point of points) {
		const near = clusters.find(
			({ at }) => Math.abs(at.x - point.at.x) <= radius && Math.abs(at.y - point.at.y) <= radius,
		);
		if (near === undefined) {
			clusters.push({ at: point.at, points: [point] });
		} else {
			near.points.push(point);
			near.at = {
				x: near.points.reduce((sum, { at }) => sum + at.x, 0) / near.points.length,
				y: near.points.reduce((sum, { at }) => sum + at.y, 0) / near.points.length,
			};
		}
	}
	return clusters;
};

export function JournalMap(props: {
	readonly onSelect: (id: string) => void;
	readonly points: readonly JournalMapPoint[];
}) {
	const t = useT();
	const headingId = useId();
	const placed = props.points.map((point) => ({ ...point, at: project(point) }));
	const key = pointsKey(props.points);
	const [fitted, setFitted] = useState(key);
	const [view, setView] = useState(() =>
		fitView(
			placed.map(({ at }) => at),
			FIT_ZOOM,
		),
	);
	const [opened, setOpened] = useState<readonly string[]>([]);

	if (fitted !== key) {
		setFitted(key);
		setView(
			fitView(
				placed.map(({ at }) => at),
				FIT_ZOOM,
			),
		);
		setOpened([]);
	}

	const clusters = cluster(placed, visibleWidth(view) * CLUSTER_SHARE).filter(({ at }) =>
		isVisible(view, at),
	);
	const listed = placed.filter(({ id }) => opened.includes(id));

	const expand = (group: Cluster) => {
		const next = fitView(
			group.points.map(({ at }) => at),
			MAX_ZOOM,
		);
		if (next.zoom >= MAX_ZOOM || next.zoom <= view.zoom) {
			setOpened(group.points.map(({ id }) => id));
		} else {
			setView(next);
		}
	};

	return (
		<div className="grid gap-3">
			<MapSurface
				view={view}
				onViewChange={setView}
				label={t(kernelMessage("client.map.label"))}
				keysHint={t(kernelMessage("client.map.keys"))}
			>
				{clusters.map((group) => {
					const first = group.points[0];
					return group.points.length === 1 ? (
						<button
							type="button"
							key={first.id}
							aria-label={Text(first.name)}
							style={overlayPosition(view, group.at)}
							onClick={() => props.onSelect(first.id)}
							className="group absolute -translate-x-1/2 -translate-y-full origin-bottom rounded-sm transition-transform duration-100 hover:scale-110 focus-visible:outline-2 focus-visible:outline-focus motion-reduce:transition-none"
						>
							<MapMark />
							<span
								aria-hidden="true"
								className="pointer-events-none absolute bottom-full left-1/2 mb-1 hidden max-w-48 -translate-x-1/2 truncate rounded-sm bg-raised px-2 py-0.5 text-label text-text shadow-small group-hover:block group-focus-visible:block"
							>
								{first.name}
							</span>
						</button>
					) : (
						<button
							type="button"
							key={first.id}
							onClick={() => expand(group)}
							style={overlayPosition(view, group.at)}
							aria-label={t(
								kernelMessage("client.journal-map.cluster", { count: group.points.length }),
							)}
							className="absolute flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-accent-ink bg-accent text-label font-semibold text-accent-ink tabular-nums shadow-small transition-transform duration-100 hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus motion-reduce:transition-none"
						>
							{group.points.length}
						</button>
					);
				})}
			</MapSurface>
			{listed.length > 0 && (
				<section className="grid gap-1" aria-labelledby={headingId}>
					<div className="flex items-center justify-between gap-2">
						<h3 id={headingId} className="text-label font-semibold text-text-muted">
							{t(kernelMessage("client.journal-map.cluster", { count: listed.length }))}
						</h3>
						<IconButton
							size="sm"
							onClick={() => setOpened([])}
							label={t(kernelMessage("common.action.close"))}
						>
							<AppIcon name="x" />
						</IconButton>
					</div>
					<ul className="grid divide-y divide-border">
						{listed.map((point) => (
							<li key={point.id}>
								<button
									type="button"
									onClick={() => props.onSelect(point.id)}
									className="flex min-h-10 w-full items-center rounded-sm px-2 text-start text-body text-text hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:min-h-11"
								>
									<span className="truncate">{point.name}</span>
								</button>
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}
