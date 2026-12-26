import { App } from "@capacitor/app";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { Effect } from "effect";

import {
	createDeepLinkBridge,
	type DeepLinkClaims,
	type DeepLinkNavigator,
	NativeAppError,
	type NativeAppSource,
	takeLaunchUrl,
} from "#/modules/navigation/deep-link";

export const nativeListener = <E>(add: Effect.Effect<PluginListenerHandle, E>) =>
	Effect.map(add, (listener) => () => void listener.remove());

const nativeAppError = (cause: unknown) => new NativeAppError({ cause });

const capacitorAppSource: NativeAppSource = {
	exitApp: () => void App.exitApp(),
	onBackButton: (handler) =>
		nativeListener(
			Effect.tryPromise({
				catch: nativeAppError,
				try: () => App.addListener("backButton", () => handler()),
			}),
		),
	onUrlOpen: (handler) =>
		nativeListener(
			Effect.tryPromise({
				catch: nativeAppError,
				try: () => App.addListener("appUrlOpen", (event) => handler(event.url)),
			}),
		),
	getLaunchUrl: () =>
		takeLaunchUrl(
			globalThis.sessionStorage,
			Effect.tryPromise({ catch: nativeAppError, try: () => App.getLaunchUrl() }).pipe(
				Effect.map((launch) => launch?.url ?? null),
			),
		),
};

export const isNativePlatform = () => Capacitor.isNativePlatform();

export function startNativeNavigation(
	navigator: DeepLinkNavigator,
	claims: DeepLinkClaims["Service"],
) {
	if (!isNativePlatform()) {
		return { destroy: () => {} };
	}
	return createDeepLinkBridge(capacitorAppSource, navigator, claims);
}
