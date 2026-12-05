import { kernelMessage } from "@ryot-app/kernel-messages/message";
import {
	browserResultEntries,
	EntityCard,
	itemCountMessage,
} from "@ryot-app/plugin-client-sdk/browser";
import type { EntityBrowserLayout, EntityReference } from "@ryot-app/plugin-client-sdk/plugin";
import { useDisplayText, useT } from "@ryot-app/plugin-client-sdk/react";
import { type ItemSelection, resultsLayoutClasses, SelectableItem } from "@ryot-app/plugin-ui-sdk";
import type { EntityBrowserResultItem } from "@ryot-app/ryotql-recipes/saved-views";

const countMessage = (count: number | undefined) =>
	count === undefined
		? kernelMessage("renderer.collections.count-unavailable")
		: itemCountMessage(count);

const CollectionCard = ({
	count,
	layout,
	reference,
}: {
	readonly count: number | undefined;
	readonly reference: EntityReference;
	readonly layout: Exclude<EntityBrowserLayout, "table">;
}) => {
	const t = useT();
	return (
		<EntityCard
			layout={layout}
			reference={reference}
			eyebrow={t(kernelMessage("definition.entity-schema.collection"))}
			title={reference.name ?? t(kernelMessage("renderer.collections.untitled"))}
			detail={<span className="text-xs text-text-muted">{t(countMessage(count))}</span>}
		/>
	);
};

export const CollectionCardResults = ({
	items,
	layout,
	selection,
}: {
	readonly selection: undefined | ItemSelection;
	readonly items: readonly EntityBrowserResultItem[];
	readonly layout: Exclude<EntityBrowserLayout, "table">;
}) => {
	const displayText = useDisplayText();
	const { references } = browserResultEntries(items);
	const counts = new Map(
		items.map(({ cells, entityId }) => {
			const value = cells.find((cell) => cell.key === "memberCount")?.value.value;
			return [entityId, typeof value === "number" ? value : undefined];
		}),
	);
	return (
		<div className="@container">
			<div className={resultsLayoutClasses[layout]}>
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
						/>
					</SelectableItem>
				))}
			</div>
		</div>
	);
};
