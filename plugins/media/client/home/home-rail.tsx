import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	collectManagedAssetLocators,
	ManagedAssetProvider,
	type RyotQueryResult,
	type Text,
	useEntityName,
} from "@ryot-io/plugin-client-sdk/react";
import type { EntityArtworkShape } from "@ryot-io/plugin-kit/schema";
import { ProgressBar } from "@ryot-io/plugin-ui-sdk";
import { fieldSyncState } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { isValidElement, type ReactElement } from "react";

import type { MediaImageAsset } from "../../shared/media-image";
import { mediaActivityLoggerOf } from "../media/activity-log/loggers";
import { type MarkableTitle, titleProgress } from "../media/activity-log/title-mark";
import {
	mediaArtworkClass,
	type MediaSavedViewPresentationSubject,
} from "../media/entity-presentation";
import { MediaEntityTile, MediaRailFrame } from "../media/entity-rail";
import { MediaLibraryTitle } from "../media/library-title";
import { mediaSyncCounts } from "../media/sync-counts";
import { TitleCardMenu, TitleLeadActions, useTitleLogForm } from "../media/title-mark";
import { useMediaMessages } from "../messages";

/**
 * Where a rail renders: under its own title on the Media screen, where an empty rail is left out,
 * or as a Home section, whose title the host shows and which says when it is empty.
 */
export type HomeRailPlacement =
	{ readonly kind: "screen" } | { readonly kind: "section"; readonly empty: Text | ReactElement };

export type HomeTile = {
	readonly key: string;
	/** Set to offer the title's marks and menu on its artwork. */
	readonly markable?: HomeMarkable;
	readonly aspect: EntityArtworkShape;
	readonly art?: undefined | MediaImageAsset;
	readonly isInMediaLibrary?: boolean | undefined;
	readonly item: MediaSavedViewPresentationSubject;
	readonly lines?: undefined | readonly (string | undefined)[];
};

type HomeMarkable = MarkableTitle & { readonly schemaSlug: string };

function HomeRailEmpty(props: { readonly placement?: undefined | HomeRailPlacement }) {
	if (props.placement?.kind !== "section") {
		return null;
	}
	const { empty } = props.placement;
	return isValidElement(empty) ? empty : <p className="text-label text-text-muted">{empty}</p>;
}

const tileArt = (tile: HomeTile) => tile.art ?? tile.item.image ?? undefined;
const syncItem = (tile: HomeTile) => ({ ...tile.item, art: tileArt(tile) });

export function HomeRail<Data>(props: {
	readonly title: Text;
	readonly compact: boolean;
	/** A line above the tiles that says which titles these are. */
	readonly caption?: Text | undefined;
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
					<>
						{props.caption === undefined ? null : (
							<p className="text-label text-text-muted">{props.caption}</p>
						)}
						{feature === undefined ? null : <HomeFeature tile={feature} compact={props.compact} />}
					</>
				}
			>
				{tiles.map((tile) => (
					<MediaEntityTile
						key={tile.key}
						art={tile.art}
						item={tile.item}
						lines={tile.lines}
						aspect={tile.aspect}
						compact={props.compact}
						markable={tile.markable}
						isInMediaLibrary={tile.isInMediaLibrary}
					/>
				))}
			</MediaRailFrame>
		</ManagedAssetProvider>
	);
}

function HomeFeature(props: { readonly tile: HomeTile; readonly compact: boolean }) {
	const { tile, compact } = props;
	const { markable } = tile;
	const text = useMediaMessages();
	const art = tileArt(tile);
	const name = useEntityName()(tile.item);
	const logger = markable && mediaActivityLoggerOf(markable.schemaSlug);
	const { form, openLog } = useTitleLogForm({ logger, compact, entityId: tile.item.id });
	const title = markable && { ...markable, name };
	const progress = title === undefined ? 0 : titleProgress(title);
	const actions =
		title === undefined || logger === undefined ? null : (
			<div className={clsx("flex flex-wrap items-center gap-2", compact || "pt-1")}>
				<TitleLeadActions title={title} logger={logger} onLog={openLog}>
					<TitleCardMenu title={title} logger={logger} compact={compact} />
				</TitleLeadActions>
			</div>
		);
	return (
		<div className="relative isolate grid gap-4 overflow-hidden rounded-xl bg-surface p-4">
			{art === undefined ? null : (
				<div aria-hidden="true" className="absolute inset-0 -z-10">
					<AssetArtWell
						asset={art}
						monogram=""
						className="size-full scale-125 opacity-60 blur-2xl saturate-150"
					/>
					<div className="absolute inset-0 bg-linear-to-r from-surface/40 to-surface/90" />
				</div>
			)}
			<div className="flex items-center gap-4">
				<PluginLink
					className="shrink-0"
					to={{ kind: "entity", entityId: tile.item.id }}
					aria-label={text("common.open-named", { name })}
				>
					<AssetArtWell
						asset={art}
						monogram={tile.item.name}
						state={fieldSyncState(art, tile.item)}
						icon={tile.item.restriction ? "lock" : undefined}
						className={mediaArtworkClass({ compact, layout: "rail", aspect: tile.aspect })}
					/>
				</PluginLink>
				<div className="grid min-w-0 flex-1 gap-2">
					<PluginLink className="hover:underline" to={{ kind: "entity", entityId: tile.item.id }}>
						<MediaLibraryTitle
							name={name}
							className="line-clamp-2 font-display text-title"
							isInMediaLibrary={tile.isInMediaLibrary ?? false}
						/>
					</PluginLink>
					{(tile.lines ?? []).map((line) =>
						line === undefined ? null : (
							<p key={line} className="line-clamp-2 text-body text-text-muted">
								{line}
							</p>
						),
					)}
					{progress === 0 ? null : (
						<ProgressBar
							max={100}
							tone="success"
							value={progress * 100}
							className="w-full max-w-64"
							label={text("primitives.progress")}
						/>
					)}
					{compact ? null : actions}
				</div>
			</div>
			{compact ? actions : null}
			{form}
		</div>
	);
}
