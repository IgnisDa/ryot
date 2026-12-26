import { useFormatters } from "@ryot-io/plugin-client-sdk/react";
import { Button, formatClock } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import { useState } from "react";

import type { VideoChapter } from "../../../shared/video-chapters";
import { MediaExternalLink, MediaOverviewSection } from "../../media/primitives";
import { useMediaMessages } from "../../messages";

const COLLAPSED_CHAPTERS = 12;

export function VideoTagsSection(props: { readonly tags: readonly string[] }) {
	const text = useMediaMessages();
	const formatters = useFormatters();
	return props.tags.length === 0 ? null : (
		<MediaOverviewSection title={text("property.tags")}>
			<p className="max-w-[62ch] text-label text-text-muted">
				{formatters.list({ type: "unit", style: "short" }).format(props.tags)}
			</p>
		</MediaOverviewSection>
	);
}

export function VideoChaptersSection(props: {
	readonly compact: boolean;
	readonly chapters: readonly VideoChapter[];
}) {
	const text = useMediaMessages();
	const [expanded, setExpanded] = useState(false);
	if (props.chapters.length === 0) {
		return null;
	}
	const shown = expanded ? props.chapters : props.chapters.slice(0, COLLAPSED_CHAPTERS);
	return (
		<MediaOverviewSection
			title={text("property.chapters")}
			action={
				props.chapters.length > COLLAPSED_CHAPTERS ? (
					<Button variant="link" onClick={() => setExpanded(!expanded)}>
						{text(expanded ? "video.chapters-fewer" : "video.chapters-all")}
					</Button>
				) : undefined
			}
		>
			<ol className={clsx("gap-x-10", props.compact ? "columns-1" : "columns-2")}>
				{shown.map((chapter) => (
					<li
						key={chapter.startSeconds}
						className="grid break-inside-avoid grid-cols-[4rem_minmax(0,1fr)] items-baseline py-1.5"
					>
						<span className="text-label text-text-muted tabular-nums">
							{formatClock(chapter.startSeconds)}
						</span>
						{chapter.url === null || chapter.url === undefined ? (
							<span className="text-label text-text">{chapter.name}</span>
						) : (
							<MediaExternalLink href={chapter.url} label={chapter.name} />
						)}
					</li>
				))}
			</ol>
		</MediaOverviewSection>
	);
}
