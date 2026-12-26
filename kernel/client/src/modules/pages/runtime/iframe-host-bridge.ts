import type { PageShortcutKey, PluginOperationOutcome } from "@ryot-io/plugin-client-contract";
import { Effect } from "effect";
import type { RefObject } from "react";

import {
	isDisplayTextAllowed,
	openPluginBridge,
	type PluginBridgeLocaleState,
	type PluginBridgeSession,
} from "#/modules/pages/bridge/session";
import { frameNamespaces } from "#/modules/pages/runtime/iframe-host-locale";
import type { PageIframeHostProps } from "#/modules/pages/runtime/iframe-host-props";

/**
 * Opens the bridge to a frame's page, or nothing when that fails at once. What a page asks for
 * reaches the shell only while its session is the host's current one and the page may act.
 */
export function openHostBridge(options: {
	readonly port: MessagePort;
	readonly onReady: () => void;
	readonly onStale: () => void;
	readonly onFailure: () => void;
	/** Sends the location again if a step back the page asked for has not moved it. */
	readonly onSettleBack: () => void;
	readonly documentKey: RefObject<string>;
	readonly locale: PluginBridgeLocaleState;
	readonly updatePending: RefObject<boolean>;
	readonly latest: RefObject<PageIframeHostProps>;
	readonly onOverlayCount: (count: number) => void;
	readonly onContentHeight: (height: number) => void;
	readonly bridge: RefObject<undefined | PluginBridgeSession>;
	readonly onPageShortcuts: (shortcuts: readonly PageShortcutKey[]) => void;
}) {
	const connection: { failed: boolean; session?: PluginBridgeSession } = { failed: false };
	const { latest, bridge, documentKey } = options;
	const isCurrent = () => bridge.current === connection.session;
	const canAct = () =>
		latest.current.active && !latest.current.inert && !options.updatePending.current;
	const session = openPluginBridge({
		handlers: latest,
		port: options.port,
		locale: options.locale,
		onReady: options.onReady,
		page: latest.current.page,
		viewport: latest.current.viewport,
		navigation: latest.current.navigation,
		documentKey: latest.current.documentKey,
		theme: latest.current.theme.getSnapshot(),
		inline: latest.current.embedded === "inline",
		compositionHash: latest.current.compositionHash,
		onFailure: () => {
			connection.failed = true;
			options.onFailure();
		},
		onNavigateBack: () => {
			latest.current.onNavigateBack();
			options.onSettleBack();
		},
		onContentHeight: (height) => {
			if (isCurrent()) {
				options.onContentHeight(height);
			}
		},
		onScreenState: (state) => {
			if (isCurrent()) {
				latest.current.onScreenState(state);
			}
		},
		onPageShortcuts: (shortcuts) => {
			if (isCurrent()) {
				options.onPageShortcuts(shortcuts);
			}
		},
		onDiagnostic: ({ type, cause, requestId }) =>
			Effect.runSync(Effect.logError("Plugin bridge request failed", { type, requestId }, cause)),
		onOverlayState: (overlays) => {
			if (isCurrent()) {
				options.onOverlayCount(overlays.count);
				latest.current.onOverlayState(overlays);
			}
		},
		onDevice: (request) =>
			!canAct()
				? Effect.succeed({ outcome: "success" as const, value: { status: "denied" as const } })
				: latest.current.onDevice(request),
		onIosLiveActivity: (request) =>
			!canAct()
				? Effect.succeed({ outcome: "success" as const, value: { status: "denied" as const } })
				: latest.current.onIosLiveActivity(request),
		onBackgroundOperation: (request, binding) =>
			!canAct()
				? Effect.succeed({ outcome: "failure", reason: "operation-failed" })
				: latest.current.onBackgroundOperation(request, binding),
		onOperation: (request) =>
			latest.current.onInvokeOperation(request).pipe(
				Effect.map((outcome): PluginOperationOutcome => {
					if (outcome.outcome !== "stale-session") {
						return outcome;
					}
					if (isCurrent()) {
						options.onStale();
					}
					return { outcome: "failure", reason: "operation-failed" };
				}),
			),
		onHeader: (request) => {
			const current = latest.current.navigation;
			const title = request.header?.title ?? null;
			if (
				request.index === current.index &&
				request.key === current.key &&
				(title === null || isDisplayTextAllowed(title, frameNamespaces(latest.current.page)))
			) {
				latest.current.onHeader({ title, key: request.key, index: request.index });
			}
		},
		onHostScreen: (request) => {
			const accepted = latest.current;
			if (!canAct() || documentKey.current !== accepted.documentKey) {
				return Effect.succeed({ kind: "cancelled" });
			}
			return Effect.suspend(() => {
				const current = latest.current;
				return current.active &&
					current.documentKey === accepted.documentKey &&
					current.navigation.key === accepted.navigation.key
					? accepted.onHostScreen(request)
					: Effect.succeed({ kind: "cancelled" as const });
			}).pipe(
				Effect.tap((outcome) =>
					outcome.kind === "changed" ? accepted.mutationCompleted.refresh : Effect.void,
				),
			);
		},
	});
	if (connection.failed) {
		return undefined;
	}
	connection.session = session;
	return session;
}
