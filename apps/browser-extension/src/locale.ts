import { fallbackChain, preferredLocale } from "@ryot-io/i18n/locale";
import { Schema } from "effect";

import { extensionLocales } from "../dist/messages/catalog";

const isExtensionLocale = Schema.is(Schema.Literals(extensionLocales));

/** The language of the extension: the first one the browser prefers that Ryot is translated to. */
export const extensionLocale = () => preferredLocale(navigator.languages, extensionLocales);

/** The locales to load catalogs of for a language, English last. */
export const catalogLocalesFor = (locale: string) =>
	fallbackChain(locale, extensionLocales).filter(isExtensionLocale);
