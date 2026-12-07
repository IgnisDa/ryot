import { catalogRegistry } from "@ryot-io/i18n/catalog";
import { format } from "@ryot-io/i18n/format";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import type { Message } from "@ryot-io/i18n/message";
import { compilePluginCatalog } from "@ryot-io/plugin-kit/testing";
import { Effect } from "effect";

const mediaPackageRoot = new URL(
	"../",
	import.meta.resolve("@ryot-io/media-plugin/shared/analytics-recipes"),
).pathname;

export const renderMediaMessage = Effect.fn("renderMediaMessage")(function* (message: Message) {
	const catalog = yield* compilePluginCatalog(mediaPackageRoot);
	return format(
		catalogRegistry([{ catalog, locale: SOURCE_LOCALE, namespace: message.namespace }]),
		SOURCE_LOCALE,
		message,
	);
});
