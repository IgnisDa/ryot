import { createRyotMutation, useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { useMediaMessages } from "../messages";
import type { MediaCollectionList } from "./summary-state";

const manageCollections = createRyotMutation<{ readonly entityId: string }, void>(
	({ input, client }) => client.screens.addToCollection(input).pipe(Effect.asVoid),
);

/** Opens the collections a title is in, for a button or a menu item. */
export function useMediaCollections(props: {
	readonly entityId: string;
	readonly collections: MediaCollectionList;
}) {
	const text = useMediaMessages();
	const mutation = useRyotMutation(manageCollections);
	return {
		disabled: mutation.isPending,
		open: () => mutation.mutate({ entityId: props.entityId }),
		label: text(props.collections.items.length === 0 ? "collections.add" : "collections.change"),
		error:
			mutation.error === null ? null : (
				<span role="alert" className="text-label text-danger">
					{text("collections.open-failed")}
				</span>
			),
	};
}
