import { AssetArtWell } from "@ryot-io/plugin-client-sdk/react";
import { Shelf } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import type { TrailerList } from "../../shared/trailer";
import { useMediaMessages } from "../messages";
import { MediaExternalLink, MediaOverviewSection } from "./primitives";

function MediaTrailersSection(props: {
	readonly compact: boolean;
	readonly trailers: TrailerList;
}) {
	const text = useMediaMessages();
	const trailers = (props.trailers ?? []).filter((trailer) => trailer !== null);
	if (trailers.length === 0) {
		return null;
	}
	const title = text("property.trailers");
	return (
		<MediaOverviewSection title={title}>
			<Shelf label={title} compact={props.compact}>
				{trailers.map(({ name, youtubeId }) => {
					const label = name ?? text("overview.trailer");
					return (
						<MediaExternalLink
							key={youtubeId}
							href={`https://www.youtube.com/watch?v=${youtubeId}`}
							label={text("overview.watch-trailer", { name: label })}
							className={clsx(
								"flex shrink-0 flex-col gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-accent",
								props.compact ? "w-64" : "w-72",
							)}
						>
							<span className="relative block">
								<AssetArtWell
									state="ready"
									monogram={label}
									className="aspect-video w-full"
									asset={{
										type: "remote",
										url: `https://i.ytimg.com/vi/${youtubeId}/mqdefault.jpg`,
									}}
								/>
								<span className="absolute inset-0 grid place-items-center">
									<span className="grid size-11 place-items-center rounded-full bg-black/60 text-white">
										<AppIcon name="play" />
									</span>
								</span>
							</span>
							<span className="line-clamp-2 font-medium text-label text-text">{label}</span>
						</MediaExternalLink>
					);
				})}
			</Shelf>
		</MediaOverviewSection>
	);
}

export const mediaTrailersLeading = (input: {
	readonly compact: boolean;
	readonly summary: { readonly trailers: TrailerList };
}) => <MediaTrailersSection compact={input.compact} trailers={input.summary.trailers} />;
