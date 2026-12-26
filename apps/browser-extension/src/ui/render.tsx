import { catalogRegistry } from "@ryot-io/i18n/catalog";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { I18nProvider } from "@ryot-io/i18n/react";
import { loadKernelCatalog } from "@ryot-io/kernel-messages/catalog";
import { Effect } from "effect";
import { type ComponentType, StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";

import { loadExtensionCatalog } from "../../dist/messages/catalog";
import { catalogLocalesFor, extensionLocale } from "../locale";
import { type ExtensionView, useExtensionView } from "./control";
import { extensionMessage } from "./messages";

import "./style.css";

const loadOwnCatalogs = (locale: string) =>
	Effect.forEach(
		catalogLocalesFor(locale),
		(candidate) =>
			Effect.all([
				Effect.map(loadKernelCatalog(candidate), (catalog) => ({
					catalog,
					locale: candidate,
					namespace: KERNEL_NAMESPACE,
				})),
				Effect.map(loadExtensionCatalog(candidate), (catalog) => ({
					catalog,
					locale: candidate,
					namespace: extensionMessage.namespace,
				})),
			]),
		{ concurrency: "unbounded" },
	).pipe(Effect.map((entries) => catalogRegistry(entries.flat())));

const Root = (props: {
	readonly locale: string;
	readonly page: ComponentType<ExtensionView>;
	readonly registry: ReturnType<typeof catalogRegistry>;
}) => {
	const { locale, registry } = props;
	const view = useExtensionView();
	const catalogs = view?.status.catalogs;
	const complete = useMemo(() => catalogRegistry(catalogs ?? [], registry), [catalogs, registry]);
	return (
		<I18nProvider locale={locale} registry={complete}>
			{view && <props.page {...view} />}
		</I18nProvider>
	);
};

export const renderPage = (page: ComponentType<ExtensionView>) => {
	const root = document.getElementById("root");
	if (!root) {
		throw new Error("Root element not found");
	}
	const locale = extensionLocale();
	document.documentElement.lang = locale;
	void Effect.runPromise(
		Effect.map(loadOwnCatalogs(locale), (registry) =>
			createRoot(root).render(
				<StrictMode>
					<Root page={page} locale={locale} registry={registry} />
				</StrictMode>,
			),
		),
	);
};
