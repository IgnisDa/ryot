import { Card, ProgressBar } from "@ryot-io/plugin-ui-sdk";

import { useMediaMessages } from "../../messages";

type ShowProgressProps = {
	readonly name: string;
	readonly totalEpisodes: number;
	readonly watchedEpisodes: number;
};

const ShowProgress = ({ name, totalEpisodes, watchedEpisodes }: ShowProgressProps) => {
	const text = useMediaMessages();
	const boundedWatched = Math.max(0, Math.min(watchedEpisodes, totalEpisodes));
	const remaining = Math.max(0, totalEpisodes - boundedWatched);

	return (
		<Card className="grid gap-3">
			<div className="grid gap-1">
				<h3 className="text-heading font-semibold text-text">{name}</h3>
				<p className="text-body text-text-muted">
					{remaining > 0
						? text("show.progress-remaining", { remaining, watched: boundedWatched })
						: text("show.progress-complete", { watched: boundedWatched })}
				</p>
			</div>
			<ProgressBar
				tone="accent"
				value={boundedWatched}
				max={Math.max(1, totalEpisodes)}
				label={text("show.progress-label", { name })}
			/>
		</Card>
	);
};

export default ShowProgress;
