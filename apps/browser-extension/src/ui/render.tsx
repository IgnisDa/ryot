import { catalogRegistry } from "@ryot-io/i18n/catalog";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { I18nProvider } from "@ryot-io/i18n/react";
import { catalog as kernelCatalog } from "@ryot-io/kernel-messages/locales/en";
import { type ComponentType, StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";

import { catalog as extensionCatalog } from "../../dist/messages/locales/en.mjs";
import { type ExtensionView, useExtensionView } from "./control";
import { extensionMessage } from "./messages";

import "./style.css";

const ownCatalogs = [
	{ catalog: kernelCatalog, namespace: KERNEL_NAMESPACE },
	{ catalog: extensionCatalog, namespace: extensionMessage.namespace },
];

const Root = (props: { readonly page: ComponentType<ExtensionView> }) => {
	const view = useExtensionView();
	const catalogs = view?.status.catalogs;
	const registry = useMemo(
		() =>
			catalogRegistry(
				[...ownCatalogs, ...(catalogs ?? [])].map(({ catalog, namespace }) => ({
					catalog,
					namespace,
					locale: SOURCE_LOCALE,
				})),
			),
		[catalogs],
	);
	return (
		<I18nProvider registry={registry} locale={SOURCE_LOCALE}>
			{view && <props.page {...view} />}
		</I18nProvider>
	);
};

export const renderPage = (page: ComponentType<ExtensionView>) => {
	const root = document.getElementById("root");
	if (!root) {
		throw new Error("Root element not found");
	}
	createRoot(root).render(
		<StrictMode>
			<Root page={page} />
		</StrictMode>,
	);
};
