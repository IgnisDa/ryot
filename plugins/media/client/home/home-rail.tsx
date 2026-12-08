import {
	collectManagedAssetLocators,
	ManagedAssetProvider,
	type RyotQueryResult,
	type Text,
} from "@ryot-io/plugin-client-sdk/react";
import { Badge } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

import type { MediaImageAsset } from "../../shared/media-image";
import type {
	MediaArtworkAspect,
	MediaSavedViewPresentationSubject,
} from "../media/entity-presentation";
import { MediaEntityTile, MediaRailFrame } from "../media/entity-rail";
import { mediaSyncCounts } from "../media/sync-counts";

export type HomeTile = {
	readonly key: string;
	readonly overlay?: ReactNode;
	readonly aspect: MediaArtworkAspect;
	readonly art?: undefined | MediaImageAsset;
	readonly isInMediaLibrary?: boolean | undefined;
	readonly item: MediaSavedViewPresentationSubject;
	readonly lines?: undefined | readonly (string | undefined)[];
};

export function HomeTileBadge(props: { readonly label: string }) {
	return (
		<Badge variant="neutral" className="absolute top-1.5 left-1.5">
			{props.label}
		</Badge>
	);
}

const tileArt = (tile: HomeTile) => tile.art ?? tile.item.image ?? undefined;

export function HomeRail<Data>(props: {
	readonly title: Text;
	readonly compact: boolean;
	readonly result: RyotQueryResult<Data>;
	readonly tiles: (data: Data) => readonly HomeTile[];
}) {
	const { result } = props;
	if (result.data === undefined) {
		return (
			<MediaRailFrame
				title={props.title}
				compact={props.compact}
				status={
					result.status === "error" ? { kind: "error", retry: result.refetch } : { kind: "pending" }
				}
			/>
		);
	}
	const tiles = props.tiles(result.data);
	if (tiles.length === 0) {
		return null;
	}
	return (
		<ManagedAssetProvider assets={collectManagedAssetLocators(tiles.map(tileArt))}>
			<MediaRailFrame
				title={props.title}
				compact={props.compact}
				status={{ kind: "ready" }}
				sync={mediaSyncCounts(
					tiles.map((tile) => ({ ...tile.item, art: tileArt(tile) })),
					(item) => item.art,
				)}
			>
				{tiles.map((tile) => (
					<MediaEntityTile
						key={tile.key}
						art={tile.art}
						item={tile.item}
						lines={tile.lines}
						aspect={tile.aspect}
						overlay={tile.overlay}
						compact={props.compact}
						isInMediaLibrary={tile.isInMediaLibrary}
					/>
				))}
			</MediaRailFrame>
		</ManagedAssetProvider>
	);
}
