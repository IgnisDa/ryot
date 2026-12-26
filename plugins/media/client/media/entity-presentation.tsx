import type { ManagedAssetLocator } from "@ryot-io/plugin-client-sdk";
import {
	defineEntityPresentation,
	type EntityPresentationComponentProps,
	type EntityPresentationPrepare,
	PluginLink,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	collectManagedAssetLocators,
	ManagedAssetProvider,
	useEntityName,
} from "@ryot-io/plugin-client-sdk/react";
import { Result } from "@ryot-io/plugin-kit/effect";
import type { Message } from "@ryot-io/plugin-kit/messages";
import type { SelectedRowsSource } from "@ryot-io/plugin-kit/ryotql";
import type { EntityArtworkShape, EntitySyncState } from "@ryot-io/plugin-kit/schema";
import { formatDuration, resultCardClass } from "@ryot-io/plugin-ui-sdk";
import {
	artworkFit,
	fieldSyncState,
	isTitleProvisional,
	SyncPip,
} from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import type { ReactNode } from "react";

import {
	mediaEntityPresentationSource,
	type MediaPresentationData,
} from "../../shared/entity-presentations";
import type { MediaImageAsset } from "../../shared/media-image";
import { mediaAspectOf } from "../../shared/schema-aspects";
import { type MediaCopy, mediaMetadata, useMediaCopy, useMediaMessages } from "../messages";
import type { MediaActivityLogger } from "./activity-log/state";
import type { MarkableTitle } from "./activity-log/title-mark";
import { mediaDateLabel } from "./date";
import { MediaLibraryTitle } from "./library-title";
import { mediaCountLabel } from "./summary-state";
import { TitleCardMenu, TitleCheck } from "./title-mark";

export type MediaPresentationViewData<Data> = Data & {
	readonly batchAssets: readonly ManagedAssetLocator[];
};

export type MediaSavedViewPresentationSubject = EntitySyncState & {
	readonly id: string;
	readonly name: string;
	readonly restriction?: null | Message;
	readonly image: null | MediaImageAsset;
	readonly schemaSlug?: string | undefined;
};

type MediaArtworkLayout = "grid" | "list" | "rail";

const GRID_ASPECT_CLASS: Record<EntityArtworkShape, string> = {
	wide: "aspect-video",
	logo: "aspect-square",
	portrait: "aspect-2/3",
	square: "aspect-square",
};

export const mediaAspectClass = (aspect: EntityArtworkShape) => GRID_ASPECT_CLASS[aspect];

const RAIL_WIDTH_CLASS: Record<EntityArtworkShape, { compact: string; regular: string }> = {
	logo: { compact: "w-42", regular: "w-48" },
	square: { compact: "w-42", regular: "w-48" },
	portrait: { compact: "w-28", regular: "w-32" },
	wide: { compact: "w-74.75", regular: "w-85.25" },
};

export const mediaRailWidthClass = (input: {
	readonly compact: boolean;
	readonly aspect: EntityArtworkShape;
}) => RAIL_WIDTH_CLASS[input.aspect][input.compact ? "compact" : "regular"];

export const mediaArtworkClass = (input: {
	readonly compact: boolean;
	readonly layout: MediaArtworkLayout;
	readonly aspect: EntityArtworkShape;
}) => {
	if (input.layout === "grid") {
		return `${mediaAspectClass(input.aspect)} w-full`;
	}
	if (input.layout === "rail") {
		return clsx(
			input.compact ? "h-42" : "h-48",
			mediaRailWidthClass(input),
			mediaAspectClass(input.aspect),
		);
	}
	if (input.aspect === "square" || input.aspect === "logo") {
		return input.compact ? "h-14 w-14" : "h-16 w-16";
	}
	if (input.aspect === "wide") {
		return input.compact ? "h-14 w-25" : "h-16 w-28.5";
	}
	return input.compact ? "h-16 w-11" : "h-20 w-13.5";
};

const createMediaPresentationPrepare =
	<Data extends MediaSavedViewPresentationSubject>(
		sourceOf: (entitySchemaSlug: string) => SelectedRowsSource<Data>,
	): EntityPresentationPrepare<MediaPresentationViewData<Data>> =>
	({ sources, references }) => {
		const source = sourceOf(references[0]?.entitySchemaSlug ?? "");
		const decoded = Result.all(
			references.map((reference) => {
				const raw = sources.get(reference.entityId);
				if (raw === undefined) {
					return Result.fail(
						new Error(`Missing media presentation source for '${reference.entityId}'`),
					);
				}
				return Result.flatMap(source.decode(raw), (data) =>
					data.id === reference.entityId
						? Result.succeed(data)
						: Result.fail(
								new Error(`Media presentation source ID did not match '${reference.entityId}'`),
							),
				);
			}),
		);
		return Result.map(decoded, prepareMediaPresentationRows);
	};

const prepareMediaPresentationRows = <Data extends MediaSavedViewPresentationSubject>(
	rows: readonly Data[],
) => {
	const batchAssets = collectManagedAssetLocators(rows.map(({ image }) => image ?? undefined));
	return Object.fromEntries(rows.map((row) => [row.id, { ...row, batchAssets }]));
};

type MediaTitleStatus = { readonly label: string; readonly tracked: boolean };

type MediaMarks = { readonly title: MarkableTitle; readonly logger: MediaActivityLogger };

/** The marks and the menu that sit on a card's artwork, over a box shaped like that artwork. */
export function MediaCardActions(props: {
	readonly compact: boolean;
	readonly className: string;
	readonly title: MarkableTitle;
	readonly logger: MediaActivityLogger;
}) {
	const { title, logger } = props;
	return (
		<div className={clsx("pointer-events-none absolute inset-x-0 top-0", props.className)}>
			<div className="pointer-events-auto absolute top-1.5 right-1.5">
				<TitleCardMenu tone="glass" title={title} logger={logger} compact={props.compact} />
			</div>
			<div className="pointer-events-auto absolute right-1.5 bottom-1.5">
				<TitleCheck tone="glass" title={title} logger={logger} />
			</div>
		</div>
	);
}

export function MediaTitleFacts(props: {
	readonly compact: boolean;
	readonly facts: readonly string[];
	readonly status: MediaTitleStatus;
	readonly detail: string | undefined;
	readonly release: string | undefined;
}) {
	return (
		<div className={clsx("flex min-w-0 flex-col", props.compact ? "gap-1" : "gap-1.5")}>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-text-muted">
				{props.release === undefined ? null : <span>{props.release}</span>}
				{props.facts.map((fact) => (
					<span key={fact}>{fact}</span>
				))}
				<span className={clsx(props.status.tracked && "font-medium text-text")}>
					{props.status.label}
				</span>
			</div>
			{props.detail === undefined ? null : (
				<p className="text-label text-text-muted">{props.detail}</p>
			)}
		</div>
	);
}

function MediaEntityArtwork(props: {
	readonly compact: boolean;
	readonly layout: MediaArtworkLayout;
	readonly aspect: EntityArtworkShape;
	readonly data: MediaSavedViewPresentationSubject;
}) {
	const poster = props.data.image ?? undefined;
	return (
		<AssetArtWell
			asset={poster}
			monogram={props.data.name}
			state={fieldSyncState(poster, props.data)}
			icon={props.data.restriction ? "lock" : undefined}
			fit={artworkFit(
				props.data.schemaSlug === undefined ? props.aspect : mediaAspectOf(props.data.schemaSlug),
			)}
			className={clsx(
				"shrink-0",
				mediaArtworkClass({ aspect: props.aspect, layout: props.layout, compact: props.compact }),
			)}
		/>
	);
}

function MediaPresentationTitle(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly facts: ReactNode;
	readonly layout: "grid" | "list";
	readonly isInMediaLibrary?: boolean | undefined;
	readonly data: MediaSavedViewPresentationSubject;
}) {
	const entityName = useEntityName();
	return (
		<div className={clsx("flex min-w-0 flex-col", props.layout === "grid" ? "gap-1.5" : "gap-1")}>
			<span className="flex min-w-0 items-baseline gap-1.5">
				<PluginLink className="block min-w-0" to={{ kind: "entity", entityId: props.entityId }}>
					<MediaLibraryTitle
						name={entityName(props.data)}
						isInMediaLibrary={props.isInMediaLibrary ?? false}
						className={clsx(
							"line-clamp-2 font-semibold",
							props.layout === "grid" ? "leading-5 font-semibold" : "text-body",
						)}
					/>
				</PluginLink>
				{isTitleProvisional(props.data) && <SyncPip reason="translating" />}
			</span>
			{props.facts}
		</div>
	);
}

function MediaCardContent<Data extends MediaSavedViewPresentationSubject>(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly facts: ReactNode;
	readonly aspect: EntityArtworkShape;
	readonly marks?: undefined | MediaMarks;
	readonly data: MediaPresentationViewData<Data>;
}) {
	const text = useMediaMessages();
	const entityName = useEntityName();
	return (
		<ManagedAssetProvider assets={props.data.batchAssets}>
			<article
				data-layout="grid"
				data-entity-id={props.entityId}
				className={clsx(resultCardClass, props.compact ? "gap-2.5" : "gap-3")}
			>
				<div className="relative min-w-0">
					<PluginLink
						className="block min-w-0"
						to={{ kind: "entity", entityId: props.entityId }}
						aria-label={text("common.open-named", { name: entityName(props.data) })}
					>
						<MediaEntityArtwork
							layout="grid"
							data={props.data}
							aspect={props.aspect}
							compact={props.compact}
						/>
					</PluginLink>
					{props.marks === undefined ? null : (
						<MediaCardActions className="bottom-0" compact={props.compact} {...props.marks} />
					)}
				</div>
				<MediaPresentationTitle
					layout="grid"
					data={props.data}
					facts={props.facts}
					compact={props.compact}
					entityId={props.entityId}
				/>
			</article>
		</ManagedAssetProvider>
	);
}

function MediaRowContent<Data extends MediaSavedViewPresentationSubject>(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly facts: ReactNode;
	readonly aspect: EntityArtworkShape;
	readonly position?: string | undefined;
	readonly marks?: undefined | MediaMarks;
	readonly data: MediaPresentationViewData<Data>;
	readonly isInMediaLibrary?: boolean | undefined;
}) {
	const text = useMediaMessages();
	const entityName = useEntityName();
	return (
		<ManagedAssetProvider assets={props.data.batchAssets}>
			<article
				data-layout="list"
				data-entity-id={props.entityId}
				className={clsx(
					"grid min-w-0 items-center border-b border-border",
					props.position === undefined
						? "grid-cols-[auto_minmax(0,1fr)_auto]"
						: "grid-cols-[2rem_auto_minmax(0,1fr)_auto]",
					props.compact ? "gap-3 py-2.5" : "gap-4 py-3",
				)}
			>
				{props.position === undefined ? null : (
					<span className="text-right text-label font-medium text-text-muted tabular-nums">
						{props.position}
					</span>
				)}
				<PluginLink
					className="block min-w-0"
					to={{ kind: "entity", entityId: props.entityId }}
					aria-label={text("common.open-named", { name: entityName(props.data) })}
				>
					<MediaEntityArtwork
						layout="list"
						data={props.data}
						aspect={props.aspect}
						compact={props.compact}
					/>
				</PluginLink>
				<MediaPresentationTitle
					layout="list"
					data={props.data}
					facts={props.facts}
					compact={props.compact}
					entityId={props.entityId}
					isInMediaLibrary={props.isInMediaLibrary}
				/>
				{props.marks === undefined ? null : (
					<div className="flex items-center gap-1">
						<TitleCheck {...props.marks} />
						<TitleCardMenu compact={props.compact} {...props.marks} />
					</div>
				)}
			</article>
		</ManagedAssetProvider>
	);
}

export const defineMediaPresentationPair = <Data extends MediaSavedViewPresentationSubject>(input: {
	readonly aspect: EntityArtworkShape;
	readonly logger?: MediaActivityLogger;
	readonly markable?: (data: Data) => MarkableTitle;
	readonly source: (entitySchemaSlug: string) => SelectedRowsSource<Data>;
	readonly Facts: (props: { readonly data: Data; readonly compact: boolean }) => ReactNode;
}) => {
	const { Facts, logger, markable } = input;
	const prepare = createMediaPresentationPrepare(input.source);
	const useMarks = (data: Data): undefined | MediaMarks => {
		const entityName = useEntityName();
		return logger === undefined || markable === undefined
			? undefined
			: { logger, title: { ...markable(data), name: entityName(data) } };
	};
	function CardContent(props: {
		readonly compact: boolean;
		readonly entityId: string;
		readonly data: MediaPresentationViewData<Data>;
	}) {
		const marks = useMarks(props.data);
		return (
			<MediaCardContent
				marks={marks}
				data={props.data}
				aspect={input.aspect}
				compact={props.compact}
				entityId={props.entityId}
				facts={<Facts data={props.data} compact={props.compact} />}
			/>
		);
	}
	function RowContent(props: {
		readonly compact: boolean;
		readonly entityId: string;
		readonly position?: string | undefined;
		readonly data: MediaPresentationViewData<Data>;
		readonly isInMediaLibrary?: boolean | undefined;
	}) {
		const marks = useMarks(props.data);
		return (
			<MediaRowContent
				marks={marks}
				data={props.data}
				aspect={input.aspect}
				compact={props.compact}
				entityId={props.entityId}
				position={props.position}
				isInMediaLibrary={props.isInMediaLibrary}
				facts={<Facts data={props.data} compact={props.compact} />}
			/>
		);
	}
	const Card = ({
		data,
		reference,
	}: EntityPresentationComponentProps<MediaPresentationViewData<Data>>) => {
		const { compact } = useRyotViewport();
		return <CardContent data={data} compact={compact} entityId={reference.entityId} />;
	};
	const Row = ({
		data,
		reference,
	}: EntityPresentationComponentProps<MediaPresentationViewData<Data>>) => {
		const { compact } = useRyotViewport();
		return <RowContent data={data} compact={compact} entityId={reference.entityId} />;
	};
	return {
		RowContent,
		CardContent,
		rowPresentation: defineEntityPresentation({
			prepare,
			component: Row,
			entity: mediaEntityPresentation(input.aspect, "list"),
		}),
		cardPresentation: defineEntityPresentation({
			prepare,
			component: Card,
			entity: mediaEntityPresentation(input.aspect, "grid"),
		}),
	};
};

const mediaAmountLabel = (copy: MediaCopy, schemaSlug: string, amount: number) => {
	switch (schemaSlug) {
		case "manga":
			return mediaCountLabel(copy.text, amount, "chapter");
		case "anime":
		case "podcast":
			return mediaCountLabel(copy.text, amount, "episode");
		case "comic-book":
			return mediaCountLabel(copy.text, amount, "page");
		default:
			return formatDuration(copy.formatters, amount * 60, "minute");
	}
};

export const mediaEntityFacts = (
	copy: MediaCopy,
	data: Pick<MediaPresentationData, "year" | "note" | "amount" | "birthDate" | "schemaSlug">,
): readonly string[] =>
	[
		data.year === null ? null : String(data.year),
		data.birthDate === null
			? null
			: copy.text("person.born-on", { date: mediaDateLabel(copy.formatters, data.birthDate) }),
		data.amount === null ? null : mediaAmountLabel(copy, data.schemaSlug, data.amount),
		data.note,
	].filter((fact) => fact !== null);

type EntityMediaData = MediaPresentationViewData<
	Result.Result.Success<ReturnType<ReturnType<typeof mediaEntityPresentationSource>["decode"]>>
>;
const prepareEntityMedia = createMediaPresentationPrepare(mediaEntityPresentationSource);
export const mediaEntityPresentation = (aspect: EntityArtworkShape, layout: "grid" | "list") => {
	const Presentation = ({ data, reference }: EntityPresentationComponentProps<EntityMediaData>) => {
		const { compact } = useRyotViewport();
		const copy = useMediaCopy();
		const Content = layout === "grid" ? MediaCardContent : MediaRowContent;
		return (
			<Content
				data={data}
				aspect={aspect}
				compact={compact}
				entityId={reference.entityId}
				facts={mediaMetadata(copy.t, mediaEntityFacts(copy, data))}
			/>
		);
	};
	return defineEntityPresentation({ component: Presentation, prepare: prepareEntityMedia });
};
