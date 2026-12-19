import { catalogRegistry } from "@ryot-io/i18n/catalog";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { I18nProvider } from "@ryot-io/i18n/react";
import { catalog as kernelCatalog } from "@ryot-io/kernel-messages/locales/en";
import { StrictMode } from "react";
import ReactDOM from "react-dom/client";

import { catalog as extensionCatalog } from "../../../dist/messages/locales/en.mjs";
import { extensionMessage } from "../../lib/i18n";
import App from "./app.tsx";

import "./style.css";

const registry = catalogRegistry([
	{ locale: SOURCE_LOCALE, catalog: kernelCatalog, namespace: KERNEL_NAMESPACE },
	{ locale: SOURCE_LOCALE, catalog: extensionCatalog, namespace: extensionMessage.namespace },
]);

const root = document.getElementById("root");
if (!root) {
	throw new Error("Root element not found");
}

ReactDOM.createRoot(root).render(
	<StrictMode>
		<I18nProvider registry={registry} locale={SOURCE_LOCALE}>
			<App />
		</I18nProvider>
	</StrictMode>,
);
