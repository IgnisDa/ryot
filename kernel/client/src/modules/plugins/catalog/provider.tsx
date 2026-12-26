import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { Effect, Fiber } from "effect";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";

import type { ApiScope } from "#/api/scope";
import { PluginCatalogEventsService } from "#/modules/plugins/catalog/events";
import { type LoadedPluginCatalog, pluginCatalogQuery } from "#/modules/plugins/catalog/service";

type PluginCatalogProviderRuntime = {
	readonly runFork: (
		effect: Effect.Effect<never, never, PluginCatalogEventsService>,
		options?: Effect.RunOptions,
	) => Fiber.Fiber<never>;
};

type PluginCatalogContextValue = {
	readonly version: string;
	readonly refetch: () => void;
	readonly isRefreshing: boolean;
	readonly catalog: PluginClientCatalog;
	readonly invalidationRevision: number;
};

const PluginCatalogContext = createContext<undefined | PluginCatalogContextValue>(undefined);

export function usePluginCatalog() {
	const context = useContext(PluginCatalogContext);
	if (context === undefined) {
		throw new Error("usePluginCatalog must be used within PluginCatalogProvider");
	}
	return context;
}

export function useIngestionCatalogRefresh(refetch: () => void) {
	const { invalidationRevision } = usePluginCatalog();
	const previous = useRef(invalidationRevision);
	const refresh = useEffectEvent(refetch);
	useEffect(() => {
		if (previous.current !== invalidationRevision) {
			previous.current = invalidationRevision;
			refresh();
		}
	}, [invalidationRevision]);
}

const subscribeVisibility = (changed: () => void) => {
	document.addEventListener("visibilitychange", changed);
	return () => document.removeEventListener("visibilitychange", changed);
};

const documentVisible = () => document.visibilityState === "visible";

export function PluginCatalogProvider(props: {
	readonly scope: ApiScope;
	readonly children: ReactNode;
	readonly initialCatalog: LoadedPluginCatalog;
	readonly runtime: PluginCatalogProviderRuntime;
}) {
	const { userId, serverUrl } = props.scope;
	const {
		refetch,
		isFetching: isRefreshing,
		data = props.initialCatalog,
	} = useRyotQuery(pluginCatalogQuery, props.initialCatalog, { refreshOnMutation: false });
	const visible = useSyncExternalStore(subscribeVisibility, documentVisible);
	const [invalidationRevision, setInvalidationRevision] = useState(0);
	const onInvalidated = useEffectEvent(() => {
		setInvalidationRevision((revision) => revision + 1);
		refetch();
	});
	const onConnected = useEffectEvent((version: string) => {
		if (version !== data.version) {
			onInvalidated();
		}
	});

	// Browsers open at most six connections to an HTTP/1.1 server, so background tabs give theirs back.
	useEffect(() => {
		if (!visible) {
			return undefined;
		}
		const subscription = props.runtime.runFork(
			Effect.flatMap(PluginCatalogEventsService, (service) =>
				service.subscribe({ userId, serverUrl }, { onConnected, onInvalidated }),
			),
		);
		return () => {
			Effect.runFork(Fiber.interrupt(subscription));
		};
	}, [props.runtime, serverUrl, userId, visible]);

	const { version, entries: catalog } = data;
	const value = useMemo(
		() => ({ catalog, refetch, version, isRefreshing, invalidationRevision }),
		[catalog, refetch, version, isRefreshing, invalidationRevision],
	);

	return (
		<PluginCatalogContext.Provider value={value}>{props.children}</PluginCatalogContext.Provider>
	);
}
