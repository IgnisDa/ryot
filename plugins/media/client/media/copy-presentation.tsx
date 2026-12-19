import { joinMetadata } from "@ryot-io/plugin-client-sdk/react";
import { formatCalendarDate } from "@ryot-io/plugin-ui-sdk/datetime";
import type { ReactNode } from "react";

import { type MediaCopyProperties, mediaCopySpecification } from "../../shared/media-copy";
import { useMediaCopy } from "../messages";

export function MediaCopyVersion(props: {
	readonly actions?: ReactNode;
	readonly details: typeof MediaCopyProperties.Type;
}) {
	const { details } = props;
	const { t, text, local, formatters } = useMediaCopy();
	const scanSuffix = { interlaced: "i", progressive: "p" };
	const resolution =
		details.resolution === undefined
			? undefined
			: details.resolution + (details.scanType === undefined ? "" : scanSuffix[details.scanType]);
	const video = [
		...(resolution === undefined ? [] : [resolution]),
		...(details.hdr === undefined ? [] : [local(mediaCopySpecification(details.hdr))]),
		...(details.is3d === true ? [text("ownership.video-3d")] : []),
	];
	const audio = [
		...[details.audioCodec, details.audioSpatialFormat].flatMap((value) =>
			value === undefined ? [] : [local(mediaCopySpecification(value))],
		),
		...(details.audioChannels === undefined ? [] : [details.audioChannels]),
	];
	return (
		<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3">
			<div className="grid min-w-0 gap-2">
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
					<span className="text-body font-semibold text-text">
						{details.format === undefined
							? text("ownership.unknown-format")
							: local(mediaCopySpecification(details.format))}
					</span>
					{video.length > 0 && (
						<span className="text-label text-text-muted">{joinMetadata(t, video)}</span>
					)}
				</div>
				{audio.length > 0 && <p className="text-label text-text-muted">{joinMetadata(t, audio)}</p>}
				{details.acquiredOn !== undefined && (
					<p className="text-label text-text-muted">
						{text("ownership.owned-on-date", {
							date: formatCalendarDate(formatters, "date", details.acquiredOn),
						})}
					</p>
				)}
				{details.origin === "integration" && details.sourceAddedAt === undefined && (
					<p className="text-label text-text-muted">{text("ownership.from-integration")}</p>
				)}
				{details.sourceAddedAt !== undefined && (
					<p className="text-label text-text-muted">
						{text("ownership.source-added-on", {
							date: formatCalendarDate(formatters, "date", details.sourceAddedAt.slice(0, 10)),
						})}
					</p>
				)}
			</div>
			{props.actions}
		</div>
	);
}
