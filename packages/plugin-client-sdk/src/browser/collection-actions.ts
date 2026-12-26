import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Effect } from "effect";

import type { RyotClient } from "../client/client";
import type { BrowserBulkAction } from "./bulk-run";

export const addToCollectionAction = (client: RyotClient): BrowserBulkAction => ({
	kind: "screen",
	icon: "folder",
	label: kernelMessage("sdk.selection.add-to-collection"),
	open: (entityIds) =>
		client.screens
			.changeCollectionMembers({ entityIds, kind: "add" })
			.pipe(Effect.map(({ kind }) => kind === "changed")),
});

export const removeFromCollectionAction = (
	client: RyotClient,
	collectionId: string,
): BrowserBulkAction => ({
	danger: true,
	kind: "screen",
	icon: "trash-2",
	label: kernelMessage("common.action.remove"),
	open: (entityIds) =>
		client.screens
			.changeCollectionMembers({ entityIds, collectionId, kind: "remove" })
			.pipe(Effect.map(({ kind }) => kind === "changed")),
});
