import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	browserResultEntries,
	EntityCard,
	itemCountMessage,
} from "@ryot-io/plugin-client-sdk/browser";
import type { EntityBrowserLayout, EntityReference } from "@ryot-io/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	collectManagedAssetLocators,
	createRyotQuery,
	ManagedAssetProvider,
	useDisplayText,
	useRyotQuery,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { type ItemSelection, resultsLayoutClasses, SelectableItem } from "@ryot-io/plugin-ui-sdk";
import { entityArtworkClassName } from "@ryot-io/plugin-ui-sdk/sync";
import {
	COLLECTION_COVER_IMAGES,
	type CollectionCover as CollectionCoverImage,
	collectionCoversRecipe,
} from "@ryot-io/ryotql-recipes/collections";
import type { EntityBrowserResultItem } from "@ryot-io/ryotql-recipes/saved-views";

type CardLayout = Exclude<EntityBrowserLayout, "table">;

/** Loaded results only ever grow at the end, so covers load for each stretch of them once. */
const COVERED_AT_ONCE = 20;

const collectionCovers = createRyotQuery<
	{ readonly collectionIds: readonly string[] },
	ReadonlyMap<string, readonly CollectionCoverImage[]>
>(({ input, client }) => client.data.query(collectionCoversRecipe, input));

const countMessage = (count: number | undefined) =>
	count === undefined
		? kernelMessage("renderer.collections.count-unavailable")
		: itemCountMessage(count);

const CollectionCover = ({
	name,
	images,
	layout,
}: {
	readonly name: string;
	readonly layout: CardLayout;
	readonly images: readonly CollectionCoverImage[];
}) => {
	const [first] = images;
	if (layout === "list" || images.length < COLLECTION_COVER_IMAGES) {
		return (
			<AssetArtWell
				monogram={name}
				asset={first?.image}
				className={entityArtworkClassName(layout)}
			/>
		);
	}
	return (
		<div
			className={`${entityArtworkClassName(layout)} grid grid-cols-2 grid-rows-2 gap-px overflow-hidden bg-border`}
		>
			{images.map(({ id, image }) => (
				<AssetArtWell
					key={id}
					asset={image}
					shape="square"
					monogram={name}
					className="size-full min-h-0"
				/>
			))}
		</div>
	);
};

const CollectionCard = ({
	count,
	images,
	layout,
	reference,
}: {
	readonly layout: CardLayout;
	readonly count: number | undefined;
	readonly reference: EntityReference;
	readonly images: readonly CollectionCoverImage[];
}) => {
	const t = useT();
	const title = reference.name ?? t(kernelMessage("sdk.entity-results.untitled"));
	return (
		<EntityCard
			title={title}
			layout={layout}
			reference={reference}
			art={<CollectionCover name={title} layout={layout} images={images} />}
			detail={<span className="text-label text-text-muted">{t(countMessage(count))}</span>}
		/>
	);
};

const CollectionCards = ({
	items,
	layout,
	selection,
}: {
	readonly layout: CardLayout;
	readonly selection: undefined | ItemSelection;
	readonly items: readonly EntityBrowserResultItem[];
}) => {
	const displayText = useDisplayText();
	const { references } = browserResultEntries(items);
	const covers = useRyotQuery(collectionCovers, {
		collectionIds: items.map(({ entityId }) => entityId),
	}).data;
	const counts = new Map(
		items.map(({ cells, entityId }) => {
			const value = cells.find((cell) => cell.key === "memberCount")?.value.value;
			return [entityId, typeof value === "number" ? value : undefined];
		}),
	);
	return (
		<ManagedAssetProvider
			assets={collectManagedAssetLocators(
				[...(covers?.values() ?? [])].flat().map(({ image }) => image),
			)}
		>
			{references.map((reference) => (
				<SelectableItem
					selection={selection}
					id={reference.entityId}
					key={reference.entityId}
					label={displayText(reference.name)}
				>
					<CollectionCard
						layout={layout}
						reference={reference}
						count={counts.get(reference.entityId)}
						images={covers?.get(reference.entityId) ?? []}
					/>
				</SelectableItem>
			))}
		</ManagedAssetProvider>
	);
};

export const CollectionCardResults = ({
	items,
	layout,
	selection,
}: {
	readonly layout: CardLayout;
	readonly selection: undefined | ItemSelection;
	readonly items: readonly EntityBrowserResultItem[];
}) => (
	<div className="@container">
		<div className={resultsLayoutClasses[layout]}>
			{Array.from({ length: Math.ceil(items.length / COVERED_AT_ONCE) }, (_, index) =>
				items.slice(index * COVERED_AT_ONCE, (index + 1) * COVERED_AT_ONCE),
			).map((stretch) => (
				<CollectionCards
					items={stretch}
					layout={layout}
					selection={selection}
					key={stretch[0]?.entityId}
				/>
			))}
		</div>
	</div>
);
