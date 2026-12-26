import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { type RefObject, useEffect, useMemo, useRef } from "react";

import { useI18nSnapshot } from "#/modules/i18n/provider";
import {
	bridgeCatalogNamespaces,
	bridgeLocaleState,
	type PluginBridgeSession,
	servedCatalogRegistry,
} from "#/modules/pages/bridge/session";
import type { PageIframeHostProps } from "#/modules/pages/runtime/iframe-host-props";

/** Whose messages a frame may show: the kernel's, and those of the page's plugins once known. */
export const frameNamespaces = (page: PageIframeHostProps["page"]) =>
	page === undefined ? new Set([KERNEL_NAMESPACE]) : bridgeCatalogNamespaces(page.contributors);

/** Sends the page its language and messages as they change; the result is what to connect with. */
export function useBridgeLocale(
	bridge: RefObject<undefined | PluginBridgeSession>,
	{ page, servedCatalogs }: Pick<PageIframeHostProps, "page" | "servedCatalogs">,
) {
	const { locale, pluginCatalogs, registry: installedRegistry } = useI18nSnapshot();
	const registry = useMemo(
		() =>
			servedCatalogs === undefined
				? installedRegistry
				: servedCatalogRegistry(installedRegistry, servedCatalogs),
		[servedCatalogs, installedRegistry],
	);
	const namespaces =
		page === undefined ? new Set([KERNEL_NAMESPACE]) : bridgeCatalogNamespaces(page.contributors);
	const namespacesKey = namespaces === undefined ? undefined : [...namespaces].sort().join("\n");
	const pluginCatalogsLoading = pluginCatalogs === "loading";
	const bridgeLocale = useMemo(
		() =>
			bridgeLocaleState(
				locale,
				registry,
				namespacesKey === undefined ? undefined : new Set(namespacesKey.split("\n")),
				pluginCatalogsLoading,
			),
		[locale, registry, namespacesKey, pluginCatalogsLoading],
	);
	const latestLocale = useRef(bridgeLocale);
	useEffect(() => {
		latestLocale.current = bridgeLocale;
		bridge.current?.sendLocale(bridgeLocale);
	}, [bridge, bridgeLocale]);

	return latestLocale;
}
