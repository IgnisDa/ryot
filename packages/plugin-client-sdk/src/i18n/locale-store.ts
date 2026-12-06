import { catalogLocale, type CatalogRegistry, catalogRegistry } from "@ryot-app/i18n/catalog";
import type { PluginBridgeLocale } from "@ryot-app/plugin-client-contract";
import { createListeners } from "@ryot-app/ts-utils/listeners";

export type PluginLocaleStore = {
	readonly getSnapshot: () => PluginLocaleSnapshot;
	readonly subscribe: (listener: () => void) => () => void;
};

type PluginLocaleRoot = { readonly setAttribute: (name: string, value: string) => void };

type PluginLocaleSnapshot = {
	readonly locale: string;
	readonly registry: CatalogRegistry;
	readonly isPending: undefined | ((namespace: string) => boolean);
};

const snapshotOf = (payload: Omit<PluginBridgeLocale, "type">): PluginLocaleSnapshot => {
	const pending = new Set(payload.pendingNamespaces);
	return {
		locale: payload.locale,
		registry: catalogRegistry(payload.catalogs),
		isPending: pending.size === 0 ? undefined : (namespace) => pending.has(namespace),
	};
};

/**
 * The host's locale and catalogs, replaced wholesale by each `locale` message, which also sets the
 * document's `lang` and `dir`.
 */
export const createPluginLocaleStore = (
	initial: Omit<PluginBridgeLocale, "type">,
	root: PluginLocaleRoot,
) => {
	const apply = (payload: Omit<PluginBridgeLocale, "type">) => {
		const snapshot = snapshotOf(payload);
		root.setAttribute("lang", catalogLocale(snapshot.registry, snapshot.locale));
		root.setAttribute("dir", payload.dir);
		return snapshot;
	};
	let snapshot = apply(initial);
	const listeners = createListeners();
	return {
		getSnapshot: () => snapshot,
		clear: () => listeners.clear(),
		subscribe: listeners.subscribe,
		update: (payload: Omit<PluginBridgeLocale, "type">) => {
			snapshot = apply(payload);
			listeners.notify();
		},
	};
};
