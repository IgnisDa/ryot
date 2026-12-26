import { createRyotMutation, useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { StatusMessage } from "@ryot-io/plugin-ui-sdk";

import { useMediaMessages } from "../messages";
import type { MediaCollectionList } from "./summary-state";

const manageCollections = createRyotMutation<{ readonly entityId: string }, void>(
	({ input, client }) => client.screens.addToCollection(input).pipe(Effect.asVoid),
);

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
				<StatusMessage tone="error" className="text-label">
					{text("collections.open-failed")}
				</StatusMessage>
			),
	};
}
