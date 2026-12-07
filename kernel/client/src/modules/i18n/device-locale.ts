import { preferredLocale } from "@ryot-io/i18n/locale";
import { kernelLocales } from "@ryot-io/kernel-messages/catalog";

export const resolveDeviceLocale = (languages: ReadonlyArray<string> = navigator.languages) =>
	preferredLocale(languages, kernelLocales);
