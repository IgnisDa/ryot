import {
	ActiveScreenContext,
	AssetArtWell,
	assetKey,
	collectManagedAssetLocators,
	createRyotQuery,
	ManagedAssetProvider,
	paginationItems,
	useRyotInfiniteQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import {
	Button,
	ChipRadioGroup,
	EmptyState,
	IconButton,
	LoadMoreButton,
	Modal,
	ModalClose,
	Skeleton,
	StatusMessage,
	useShortcut,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { isEnrichmentActive } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import {
	type MouseEvent,
	type ReactNode,
	type RefObject,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";

import { type MediaGalleryPage, mediaGalleryRecipe } from "../../shared/artwork-recipes";
import type { EntityAssetFields } from "../../shared/entity-selections";
import { type MediaImage, mediaImagePurposes } from "../../shared/media-image";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaMessages } from "../messages";
import { MediaDetailModal } from "./detail-modal";
import { imageRendition } from "./image";
import {
	type GalleryFilter,
	galleryFilterImages,
	type GalleryFilterOption,
	galleryFilters,
	galleryStep,
	galleryTileAspect,
	galleryTileColumns,
	galleryTileFit,
} from "./image-gallery-state";
import { MediaImagesFailure } from "./population-failure";

const SWIPE_THRESHOLD = 44;

const DOT_LIMIT = 12;

const GALLERY_PAGE_SIZE = 12;
const FIRST_PAGE: null | string = null;
const STRIP_RADIUS = 2;
const LOADING_TILES = Array.from({ length: 6 }, (_, index) => index);

type GalleryQueryInput = {
	readonly entityId: string;
	readonly after: null | string;
	readonly filter: GalleryFilter;
};

type GallerySubject = {
	readonly compact: boolean;
	readonly safeAreaTop: number;
	readonly entity: { readonly id: string; readonly name: string };
};

type GalleryProps = {
	readonly name: string;
	readonly compact: boolean;
	readonly safeAreaTop: number;
	readonly onClose: () => void;
	readonly triggerRef: RefObject<null | HTMLElement>;
};

const galleryQuery = createRyotQuery<GalleryQueryInput, MediaGalleryPage>(
	({ input, client }) =>
		client.data.query(
			mediaGalleryRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
			{ entityId: input.entityId, ...(input.filter === "all" ? {} : { purpose: input.filter }) },
			{ pages: { images: { limit: GALLERY_PAGE_SIZE, after: input.after ?? undefined } } },
		),
	{
		cancelOnUnmount: true,
		entityWatch: ({ input }) => ({ visible: [], foreground: [], assets: [input.entityId] }),
	},
);

/** The gallery of one entity: `open` goes on the control that opens it, `gallery` anywhere beside. */
export const useMediaGallery = ({ entity, compact, safeAreaTop }: GallerySubject) => {
	const triggerRef = useRef<null | HTMLElement>(null);
	const [isOpen, setIsOpen] = useState(false);
	return {
		open: (event: MouseEvent<HTMLElement>) => {
			triggerRef.current = event.currentTarget;
			setIsOpen(true);
		},
		gallery: isOpen ? (
			<MediaEntityImageGallery
				compact={compact}
				name={entity.name}
				entityId={entity.id}
				triggerRef={triggerRef}
				safeAreaTop={safeAreaTop}
				onClose={() => setIsOpen(false)}
			/>
		) : null,
	};
};

/** A season's or episode's gallery, opened from its artwork or from a button beside its actions. */
export const useMediaChildGallery = (
	props: GallerySubject & { readonly entity: EntityAssetFields },
) => {
	const text = useMediaMessages();
	const { open, gallery } = useMediaGallery(props);
	const isAvailable = props.entity.assetStatus.availability !== "none";
	return {
		gallery,
		button: isAvailable ? (
			<Button onClick={open} variant="secondary">
				<AppIcon name="image" />
				{text("property.images")}
			</Button>
		) : null,
		artwork: (artwork: ReactNode, className: string) =>
			isAvailable ? (
				<button
					type="button"
					onClick={open}
					aria-label={text("gallery.label", { name: props.entity.name })}
					className={clsx(
						"rounded-lg focus-visible:outline-2 focus-visible:outline-accent",
						className,
					)}
				>
					{artwork}
				</button>
			) : (
				artwork
			),
	};
};

export function MediaImageGallery(
	props: GalleryProps & { readonly images: readonly MediaImage[] },
) {
	const [filter, setFilter] = useState<GalleryFilter>("all");
	const [limit, setLimit] = useState(GALLERY_PAGE_SIZE);
	const visible = galleryFilterImages(props.images, filter);
	return (
		<GalleryView
			{...props}
			filter={filter}
			images={visible}
			isLoading={false}
			total={visible.length}
			isFetchingNextPage={false}
			tiles={visible.slice(0, limit)}
			filters={galleryFilters(props.images)}
			onFilter={(next) => {
				setFilter(next);
				setLimit(GALLERY_PAGE_SIZE);
			}}
			onLoadMore={visible.length > limit ? () => setLimit(limit + GALLERY_PAGE_SIZE) : undefined}
		/>
	);
}

function MediaEntityImageGallery(props: GalleryProps & { readonly entityId: string }) {
	const active = useContext(ActiveScreenContext);
	return active ? <ActiveMediaEntityGallery {...props} /> : null;
}

function GalleryFilterRow(props: {
	readonly active: GalleryFilter;
	readonly filters: readonly GalleryFilterOption[];
	readonly onSelect: (filter: GalleryFilter) => void;
}) {
	const text = useMediaMessages();
	const { filters } = props;
	if (filters.length === 0) {
		return null;
	}
	return (
		<ChipRadioGroup
			overflow="scroll"
			value={props.active}
			className="px-4 pb-3"
			onChange={props.onSelect}
			label={text("gallery.filter-label")}
			options={filters.map((option) => ({
				value: option.filter,
				label: text("gallery.filter-option", { count: option.count, filter: option.filter }),
			}))}
		/>
	);
}

function GalleryLightboxFooter(props: {
	readonly name: string;
	readonly index: number;
	readonly compact: boolean;
	readonly images: readonly MediaImage[];
	readonly onSelect: (index: number) => void;
}) {
	const { index, images } = props;
	const text = useMediaMessages();
	const stripRef = useRef<HTMLDivElement>(null);
	const start = Math.max(0, index - STRIP_RADIUS);
	const thumbnails = images.slice(start, index + STRIP_RADIUS + 1);

	useEffect(() => {
		const strip = stripRef.current;
		const active = strip?.firstElementChild?.children[index - start];
		if (!strip || !(active instanceof HTMLElement)) {
			return;
		}
		strip.scrollLeft = active.offsetLeft - (strip.clientWidth - active.clientWidth) / 2;
	}, [index, start]);

	if (props.compact) {
		if (images.length > DOT_LIMIT) {
			return null;
		}
		return (
			<div className="flex justify-center gap-1.5 py-4">
				{images.map((dot, dotIndex) => (
					<span
						key={assetKey(dot)}
						className={clsx(
							"h-1 rounded-pill",
							dotIndex === index ? "w-3.5 bg-brand" : "w-1 bg-border",
						)}
					/>
				))}
			</div>
		);
	}
	return (
		<ManagedAssetProvider assets={collectManagedAssetLocators(thumbnails)}>
			<div ref={stripRef} className="overflow-x-auto px-4 py-3">
				<div className="flex w-max gap-1.5">
					{thumbnails.map((thumb, offset) => {
						const thumbIndex = start + offset;
						return (
							<button
								type="button"
								key={assetKey(thumb)}
								onClick={() => props.onSelect(thumbIndex)}
								aria-label={text("gallery.go-to-image", { index: thumbIndex + 1 })}
								className={clsx(
									"w-16 shrink-0 rounded-sm",
									thumbIndex === index ? "outline-2 outline-brand" : "opacity-45",
								)}
							>
								<AssetArtWell
									state="ready"
									monogram={props.name}
									className="aspect-video w-full"
									asset={imageRendition(thumb, "thumbnail")}
								/>
							</button>
						);
					})}
				</div>
			</div>
		</ManagedAssetProvider>
	);
}

function ActiveMediaEntityGallery(props: GalleryProps & { readonly entityId: string }) {
	const text = useMediaMessages();
	const [filter, setFilter] = useState<GalleryFilter>("all");
	const [limit, setLimit] = useState(GALLERY_PAGE_SIZE);
	const query = useRyotInfiniteQuery(
		galleryQuery,
		{ filter, entityId: props.entityId },
		{
			initialPageParam: FIRST_PAGE,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after) => ({ ...input, after }),
		},
	);
	const first = query.pages[0];
	const count = (purpose: MediaImage["purpose"]) =>
		first?.counts.find((entry) => entry.purpose === purpose)?.count ?? 0;
	const authored = first?.authored ?? [];
	const local = galleryFilterImages(authored, filter);
	const remote = paginationItems(
		query.pages,
		(page) => page.items,
		({ image }) => assetKey(image),
	).map(({ image }) => image);
	const images = [...local, ...remote];
	const total =
		local.length +
		(filter === "all"
			? mediaImagePurposes.reduce((sum, purpose) => sum + count(purpose), 0)
			: count(filter));
	const loadProviderPage = query.hasNextPage ? query.fetchNextPage : undefined;
	const assetStatus = first?.assetStatus ?? null;
	let status: ReactNode;
	if (query.isError) {
		status = (
			<StatusMessage tone="error" action={{ onClick: query.retry, label: text("gallery.retry") }}>
				{text("gallery.error")}
			</StatusMessage>
		);
	} else if (assetStatus?.state === "failed") {
		status = <MediaImagesFailure entityId={props.entityId} />;
	} else if (first?.counts.length === 0 && assetStatus?.availability === "none") {
		return <MediaImageGallery {...props} images={authored} />;
	}
	return (
		<GalleryView
			{...props}
			total={total}
			filter={filter}
			status={status}
			images={images}
			filters={galleryFilters(authored, count)}
			isFetchingNextPage={query.isFetchingNextPage}
			tiles={[...local.slice(0, limit), ...(local.length <= limit ? remote : [])]}
			onFilter={(next) => {
				setFilter(next);
				setLimit(GALLERY_PAGE_SIZE);
			}}
			isLoading={query.isPending || (assetStatus !== null && isEnrichmentActive(assetStatus))}
			onLoadMore={
				local.length > limit ? () => setLimit(limit + GALLERY_PAGE_SIZE) : loadProviderPage
			}
		/>
	);
}

function GalleryLightboxBody(props: {
	readonly name: string;
	readonly index: number;
	readonly total: number;
	readonly compact: boolean;
	readonly safeAreaTop: number;
	readonly images: readonly MediaImage[];
	readonly onSelect: (index: number) => void;
	readonly loadNext: undefined | (() => void);
}) {
	const { index, images } = props;
	const text = useMediaMessages();
	const image = images[index];
	const pointerStart = useRef<number>(undefined);

	const step = (direction: 1 | -1) => {
		if (direction === 1 && index === images.length - 1) {
			props.loadNext?.();
		}
		props.onSelect(galleryStep(index, images.length, direction));
	};

	useShortcut("ArrowLeft", () => step(-1));
	useShortcut("ArrowRight", () => step(1));
	useShortcut("Home", () => props.onSelect(0));
	useShortcut("End", () => props.onSelect(images.length - 1));

	if (image === undefined) {
		return null;
	}

	return (
		<>
			<div
				className="flex items-center justify-between gap-4 px-4 py-3"
				style={{ paddingTop: props.compact ? props.safeAreaTop + 12 : undefined }}
			>
				<div className="flex items-center gap-3">
					<span className="font-medium text-label text-text tabular-nums">
						{text("gallery.counter", { index: index + 1, total: props.total })}
					</span>
				</div>
				<ModalClose label={text("gallery.close-image")}>
					<AppIcon size="lg" name="circle-x" />
				</ModalClose>
			</div>
			<div
				className="flex min-h-0 flex-1 items-center justify-center gap-4 px-4"
				onPointerDown={(event) => {
					pointerStart.current = event.clientX;
				}}
				onPointerUp={(event) => {
					const start = pointerStart.current;
					pointerStart.current = undefined;
					if (start === undefined) {
						return;
					}
					const travelled = event.clientX - start;
					if (Math.abs(travelled) >= SWIPE_THRESHOLD) {
						step(travelled < 0 ? 1 : -1);
					}
				}}
			>
				{props.compact ? null : (
					<IconButton
						tone="filled"
						disabled={index === 0}
						onClick={() => step(-1)}
						label={text("gallery.previous")}
					>
						<AppIcon size="lg" name="chevron-left" />
					</IconButton>
				)}
				<ManagedAssetProvider assets={collectManagedAssetLocators([image])}>
					<AssetArtWell
						fit="contain"
						loading="eager"
						monogram={props.name}
						asset={imageRendition(image, "large")}
						className="max-h-full min-h-0 w-full flex-1"
					/>
				</ManagedAssetProvider>
				{props.compact ? null : (
					<IconButton
						tone="filled"
						onClick={() => step(1)}
						label={text("gallery.next")}
						disabled={index === props.total - 1}
					>
						<AppIcon size="lg" name="chevron-right" />
					</IconButton>
				)}
			</div>
			<GalleryLightboxFooter
				index={index}
				images={images}
				name={props.name}
				compact={props.compact}
				onSelect={props.onSelect}
			/>
		</>
	);
}

function GalleryView(
	props: GalleryProps & {
		readonly total: number;
		readonly status?: ReactNode;
		readonly isLoading: boolean;
		readonly filter: GalleryFilter;
		readonly isFetchingNextPage: boolean;
		readonly tiles: readonly MediaImage[];
		readonly images: readonly MediaImage[];
		readonly onLoadMore: undefined | (() => void);
		readonly filters: readonly GalleryFilterOption[];
		readonly onFilter: (filter: GalleryFilter) => void;
	},
) {
	const text = useMediaMessages();
	const [lightbox, setLightbox] = useState<number>();
	const tileRef = useRef<null | HTMLElement>(null);
	const gridRef = useRef<HTMLDivElement>(null);
	const { tiles, filter, images } = props;

	const selectFilter = (next: GalleryFilter) => {
		props.onFilter(next);
		if (gridRef.current !== null) {
			gridRef.current.scrollTop = 0;
		}
	};

	return (
		<ManagedAssetProvider assets={collectManagedAssetLocators(tiles)}>
			<MediaDetailModal
				contentRef={gridRef}
				compact={props.compact}
				onClose={props.onClose}
				triggerRef={props.triggerRef}
				title={text("property.images")}
				safeAreaTop={props.safeAreaTop}
				closeLabel={text("gallery.close")}
				label={text("gallery.label", { name: props.name })}
				toolbar={
					<GalleryFilterRow active={filter} filters={props.filters} onSelect={selectFilter} />
				}
				headerAside={
					images.length > 0 && (
						<span className="text-label text-text-muted">
							{text("gallery.count", { count: props.total })}
						</span>
					)
				}
				overlay={
					lightbox === undefined ? null : (
						<Modal
							triggerRef={tileRef}
							onClose={() => setLightbox(undefined)}
							className="flex h-full w-full flex-col bg-bg"
							label={text("gallery.position", { total: props.total, index: lightbox + 1 })}
						>
							<GalleryLightboxBody
								images={images}
								index={lightbox}
								name={props.name}
								total={props.total}
								onSelect={setLightbox}
								compact={props.compact}
								loadNext={props.onLoadMore}
								safeAreaTop={props.safeAreaTop}
							/>
						</Modal>
					)
				}
			>
				{props.status !== undefined && <div className="pb-4">{props.status}</div>}
				{props.isLoading && (
					<p role="status" className="sr-only">
						{text("gallery.loading")}
					</p>
				)}
				{!props.isLoading && props.status === undefined && images.length === 0 && (
					<EmptyState title={text("gallery.empty")} />
				)}
				<div className={clsx("grid gap-2.5", galleryTileColumns(filter, props.compact))}>
					{tiles.map((image, index) => (
						<button
							type="button"
							key={assetKey(image)}
							aria-label={text("gallery.view-image", { index: index + 1 })}
							className="rounded-lg focus-visible:outline-2 focus-visible:outline-accent"
							onClick={(event) => {
								tileRef.current = event.currentTarget;
								setLightbox(index);
							}}
						>
							<AssetArtWell
								monogram={props.name}
								fit={galleryTileFit(filter)}
								asset={imageRendition(image, "thumbnail")}
								className={clsx("w-full", galleryTileAspect(filter))}
							/>
						</button>
					))}
					{props.isLoading &&
						props.onLoadMore === undefined &&
						LOADING_TILES.map((tile) => (
							<Skeleton
								key={tile}
								className={clsx("w-full rounded-lg", galleryTileAspect(filter))}
							/>
						))}
				</div>
				{props.onLoadMore && (
					<div className="flex justify-center pt-4">
						<LoadMoreButton
							onClick={props.onLoadMore}
							isFetchingNextPage={props.isFetchingNextPage}
						/>
					</div>
				)}
			</MediaDetailModal>
		</ManagedAssetProvider>
	);
}
