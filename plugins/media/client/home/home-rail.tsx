import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	collectManagedAssetLocators,
	ManagedAssetProvider,
	type RyotQueryResult,
	type Text,
} from "@ryot-io/plugin-client-sdk/react";
import { Badge } from "@ryot-io/plugin-ui-sdk";
import { fieldSyncState } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import type { ReactNode } from "react";

import type { MediaImageAsset } from "../../shared/media-image";
import {
	type MediaArtworkAspect,
	mediaArtworkClass,
	type MediaSavedViewPresentationSubject,
} from "../media/entity-presentation";
import { MediaEntityTile, MediaRailFrame } from "../media/entity-rail";
import { MediaLibraryTitle } from "../media/library-title";
import { mediaSyncCounts } from "../media/sync-counts";
import { useMediaMessages } from "../messages";

/**
 * Where a rail renders: under its own title on the Media screen, where an empty rail is left out,
 * or as a Home section, whose title the host shows and which says when it is empty.
 */
export type HomeRailPlacement =
	{ readonly kind: "screen" } | { readonly empty: Text; readonly kind: "section" };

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

function HomeRailEmpty(props: { readonly placement?: undefined | HomeRailPlacement }) {
	return props.placement?.kind === "section" ? (
		<p className="text-label text-text-muted">{props.placement.empty}</p>
	) : null;
}

const tileArt = (tile: HomeTile) => tile.art ?? tile.item.image ?? undefined;
const syncItem = (tile: HomeTile) => ({ ...tile.item, art: tileArt(tile) });

export function HomeRail<Data>(props: {
	readonly title: Text;
	readonly compact: boolean;
	readonly result: RyotQueryResult<Data>;
	readonly placement?: undefined | HomeRailPlacement;
	readonly tiles: (data: Data) => readonly HomeTile[];
	readonly feature?: undefined | ((data: Data) => HomeTile | undefined);
}) {
	const { result } = props;
	const titleHidden = props.placement?.kind === "section";
	if (result.data === undefined) {
		return (
			<MediaRailFrame
				title={props.title}
				compact={props.compact}
				titleHidden={titleHidden}
				status={
					result.status === "error" ? { kind: "error", retry: result.refetch } : { kind: "pending" }
				}
			/>
		);
	}
	const tiles = props.tiles(result.data);
	const feature = props.feature?.(result.data);
	const shown = feature === undefined ? tiles : [feature, ...tiles];
	if (shown.length === 0) {
		return <HomeRailEmpty placement={props.placement} />;
	}
	return (
		<ManagedAssetProvider assets={collectManagedAssetLocators(shown.map(tileArt))}>
			<MediaRailFrame
				title={props.title}
				compact={props.compact}
				titleHidden={titleHidden}
				status={{ kind: "ready" }}
				sync={mediaSyncCounts(shown.map(syncItem), (item) => item.art)}
				lead={
					feature === undefined ? undefined : <HomeFeature tile={feature} compact={props.compact} />
				}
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

function HomeFeature(props: { readonly tile: HomeTile; readonly compact: boolean }) {
	const { tile } = props;
	const text = useMediaMessages();
	const art = tileArt(tile);
	return (
		<PluginLink
			to={{ kind: "entity", entityId: tile.item.id }}
			aria-label={text("common.open-named", { name: tile.item.name })}
			className="group flex items-center gap-4 rounded-lg bg-surface p-4 focus-visible:outline-2 focus-visible:outline-accent"
		>
			<div className="relative shrink-0">
				<AssetArtWell
					asset={art}
					monogram={tile.item.name}
					state={fieldSyncState(art, tile.item)}
					className={clsx(
						"shadow-sm",
						mediaArtworkClass({ layout: "rail", aspect: tile.aspect, compact: props.compact }),
					)}
				/>
				{tile.overlay === undefined ? null : (
					<div className="pointer-events-none absolute inset-0">{tile.overlay}</div>
				)}
			</div>
			<div className="grid min-w-0 gap-2">
				<MediaLibraryTitle
					name={tile.item.name}
					isInMediaLibrary={tile.isInMediaLibrary ?? false}
					className="line-clamp-2 text-title font-semibold group-hover:underline"
				/>
				{(tile.lines ?? []).map((line) =>
					line === undefined ? null : (
						<p key={line} className="line-clamp-2 text-body text-text-muted">
							{line}
						</p>
					),
				)}
			</div>
		</PluginLink>
	);
}
