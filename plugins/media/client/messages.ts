import {
	type Formatters,
	joinMetadata,
	type Text,
	useDisplayText,
	useFormatters,
	useLocalMessage,
	useMessages,
	useStampedMessages,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import type { DisplayText, LocalMessage, SelectCodes } from "@ryot-io/plugin-kit/messages";
import { useMemo } from "react";

import { type Catalog, catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";

export const useMediaMessages = () => useMessages(PLUGIN_PACKAGE_ID, catalogMessage);

/** The plugin's messages stamped for the host, such as screen titles. */
export const useMediaMessageBuilder = () => useStampedMessages(PLUGIN_PACKAGE_ID, catalogMessage);

export type MediaT = ReturnType<typeof useT>;

export type MediaText = ReturnType<typeof useMediaMessages>;

export type CountKind = SelectCodes<Catalog, "count.value", "kind">;

export type MediaGroupMemberUnit = SelectCodes<Catalog, "group.tab", "unit">;

export type MediaTitleKind = SelectCodes<Catalog, "activity.row-completion", "kind">;

export type MediaReviewKind = SelectCodes<Catalog, "activity.row-review-this", "kind">;

export type MediaCopy = {
	readonly t: MediaT;
	readonly text: MediaText;
	readonly formatters: Formatters;
	readonly display: (text: DisplayText) => Text;
	readonly local: (message: LocalMessage) => Text;
};

export const mediaMetadata = (t: MediaT, parts: readonly (string | undefined)[]) =>
	joinMetadata(
		t,
		parts.filter((part) => part !== undefined),
	);

export const useMediaCopy = (): MediaCopy => {
	const t = useT();
	const text = useMediaMessages();
	const formatters = useFormatters();
	const local = useLocalMessage(PLUGIN_PACKAGE_ID);
	const display = useDisplayText();
	return useMemo(
		() => ({ t, text, local, display, formatters }),
		[t, text, formatters, local, display],
	);
};
