import { messageBuilder } from "@ryot-io/i18n/builder";

import type { ExtensionCatalog } from "../../dist/messages/catalog";

export const extensionMessage = messageBuilder<ExtensionCatalog>("browser-extension");
