import { type DbError, unknownToMessage } from "@ryot-io/contract/errors";
import {
	boundaryReasonMessage,
	stampedBoundaryReasonOfError,
} from "@ryot-io/contract/modules/scripts/boundary-reason";
import {
	catalogLocale,
	type CatalogRegistry,
	emptyCatalogRegistry,
	type NamespaceCatalog,
	registerCatalog,
} from "@ryot-io/i18n/catalog";
import { format, formatForModel, type FormatOptions } from "@ryot-io/i18n/format";
import { fallbackChain, SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import {
	isMessage,
	KERNEL_NAMESPACE,
	type Message,
	messageNamespaces,
} from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelLocales, loadKernelCatalog } from "@ryot-io/kernel-messages/catalog";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Context, Effect, Layer, Schema } from "effect";

const isKernelLocale = Schema.is(Schema.Literals(kernelLocales));

/** Loads one locale's catalogs for the given non-kernel namespaces; unknown namespaces are omitted. */
export class MessageCatalogSource extends Context.Service<
	MessageCatalogSource,
	{
		readonly load: (
			namespaces: ReadonlyArray<string>,
			locale: string,
		) => Effect.Effect<ReadonlyArray<NamespaceCatalog>, DbError>;
	}
>()("@ryot-io/kernel-backend/platform/messages/MessageCatalogSource") {}

const mapMessages = (value: unknown, onMessage: (message: Message) => unknown): unknown => {
	if (isMessage(value)) {
		return onMessage(value);
	}
	if (Array.isArray(value)) {
		return value.map((item) => mapMessages(item, onMessage));
	}
	return isObjectRecord(value)
		? Object.fromEntries(
				Object.entries(value).map(([key, item]) => [key, mapMessages(item, onMessage)]),
			)
		: value;
};

/** The namespaces of every message nested in a value. */
const valueMessageNamespaces = (value: unknown) => {
	const messages: Message[] = [];
	mapMessages(value, (message) => messages.push(message));
	return new Set(messages.flatMap((message) => Array.from(messageNamespaces(message))));
};

/** Replaces every message nested in a model-facing value with its rendered text. */
export const renderValueMessages = (value: unknown, render: (message: Message) => string) =>
	mapMessages(value, render);

export class MessageRegistry extends Context.Service<MessageRegistry>()(
	"@ryot-io/kernel-backend/platform/messages/MessageRegistry",
	{
		make: Effect.gen(function* () {
			const source = yield* MessageCatalogSource;
			const sourceKernelCatalog = yield* loadKernelCatalog(SOURCE_LOCALE);
			/** Loads the namespaces' catalogs along the locale's fallback chain once for rendering many messages. */
			const loadRegistry = Effect.fn("MessageRegistry.loadRegistry")(function* (
				locale: string,
				namespaces: Iterable<string>,
			) {
				const pluginNamespaces = [...new Set(namespaces)].filter(
					(namespace) => namespace !== KERNEL_NAMESPACE,
				);
				let registry = emptyCatalogRegistry;
				for (const candidate of fallbackChain(locale, kernelLocales)) {
					if (isKernelLocale(candidate)) {
						registry = registerCatalog(
							registry,
							KERNEL_NAMESPACE,
							candidate,
							candidate === SOURCE_LOCALE
								? sourceKernelCatalog
								: yield* loadKernelCatalog(candidate),
						);
					}
					const loaded =
						pluginNamespaces.length === 0 ? [] : yield* source.load(pluginNamespaces, candidate);
					for (const { catalog, namespace } of loaded) {
						registry = registerCatalog(registry, namespace, candidate, catalog);
					}
				}
				return registry;
			});
			const renderer = (locale: string, namespaces: Iterable<string>, options?: FormatOptions) =>
				Effect.map(loadRegistry(locale, namespaces), (loaded) => ({
					catalogLocale: catalogLocale(loaded, locale),
					render: (message: Message): Text => format(loaded, locale, message, options),
				}));
			/**
			 * Model-facing boundaries render in the source locale, whatever the user's interface locale.
			 * `extend` adds catalogs the database doesn't hold, such as a plugin activation review's.
			 */
			const modelRenderer = (
				namespaces: Iterable<string>,
				extend: (registry: CatalogRegistry) => CatalogRegistry = (registry) => registry,
			) =>
				Effect.map(loadRegistry(SOURCE_LOCALE, namespaces), (loaded) => {
					const registry = extend(loaded);
					return (message: Message): Text => formatForModel(registry, message);
				});
			const renderForModel = (message: Message) =>
				Effect.map(modelRenderer(messageNamespaces(message)), (render): string => render(message));
			const valueForModel = (value: unknown) => {
				const namespaces = valueMessageNamespaces(value);
				return namespaces.size === 0
					? Effect.succeed(value)
					: Effect.map(modelRenderer(namespaces), (render) => renderValueMessages(value, render));
			};
			/** Message reasons render in English, as do messages nested in coded reasons; diagnostics pass through. */
			const errorForModel = (error: unknown): Effect.Effect<string, DbError> =>
				Effect.gen(function* () {
					if (!isObjectRecord(error)) {
						return unknownToMessage(error);
					}
					const { _tag, issues, reason, message } = error;
					if (isMessage(reason)) {
						const text = yield* renderForModel(reason);
						return issues === undefined ? text : `${text} ${stableStringify(issues)}`;
					}
					const boundary = stampedBoundaryReasonOfError(error);
					if (boundary !== undefined) {
						return yield* renderForModel(boundaryReasonMessage(boundary));
					}
					if (typeof _tag === "string" && reason !== undefined) {
						return `${_tag}: ${stableStringify(yield* valueForModel(reason))}`;
					}
					if (typeof message === "string" && message.length > 0) {
						return message;
					}
					return typeof _tag === "string" ? _tag : unknownToMessage(error);
				});
			return { renderer, errorForModel, modelRenderer, valueForModel, renderForModel };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
