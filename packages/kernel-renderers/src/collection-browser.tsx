import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useHostScreen, useRyot, useT } from "@ryot-io/plugin-client-sdk/react";

import { CollectionCardResults } from "./collection-card-results";
import EntityBrowserPage, { type EntityBrowserResultsRenderer } from "./entity-browser";

const renderCollectionResults: EntityBrowserResultsRenderer = ({ items, layout, selection }) =>
	layout === "table" ? undefined : (
		<CollectionCardResults items={items} layout={layout} selection={selection} />
	);

export default function CollectionBrowserPage() {
	const t = useT();
	const ryot = useRyot();
	const openScreen = useHostScreen();
	const newCollection = () =>
		openScreen(ryot.screens.editCollection({}), (outcome) => {
			if (outcome.kind === "saved") {
				ryot.navigation.push({ kind: "entity", entityId: outcome.collectionId });
			}
		});
	return (
		<EntityBrowserPage
			shareable={false}
			renderResults={renderCollectionResults}
			emptyTitle={t(kernelMessage("renderer.collections.empty-title"))}
			add={{
				open: newCollection,
				searchesOnline: false,
				label: t(kernelMessage("renderer.collections.new")),
			}}
		/>
	);
}
