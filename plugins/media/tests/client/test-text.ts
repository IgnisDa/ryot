import { registerCatalog } from "@ryot-io/i18n/catalog";
import { format, formatDisplayText } from "@ryot-io/i18n/format";
import { stampNamespace } from "@ryot-io/i18n/message";
import { testFormatters, testKernelRegistry } from "@ryot-io/kernel-messages/testing";
import { testPluginText } from "@ryot-io/plugin-client-sdk/testing";

import type { MediaCopy, MediaText } from "../../client/messages";
import { catalogMessage } from "../../shared/messages.generated";
import { englishCatalog } from "../english-catalog";
import { MEDIA_OWNER_ID } from "./served-names";

const registry = registerCatalog(testKernelRegistry, MEDIA_OWNER_ID, "en", englishCatalog);

/** Renders the media plugin's English catalog, as `useMediaMessages` does in a component. */
export const testMediaText: MediaText = testPluginText(
	MEDIA_OWNER_ID,
	catalogMessage,
	englishCatalog,
);

export const testMediaCopy: MediaCopy = {
	text: testMediaText,
	formatters: testFormatters,
	t: (message) => format(registry, "en", message),
	local: (message) => format(registry, "en", stampNamespace(MEDIA_OWNER_ID, message)),
	display: (text) => formatDisplayText((message) => format(registry, "en", message), text),
};
