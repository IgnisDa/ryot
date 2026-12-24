import type { DisplayText } from "@ryot-io/i18n/message";
import type {
	PluginBridgeViewport,
	PluginLeadingIntent,
	PluginLogicalLocation,
} from "@ryot-io/plugin-client-contract";
import { createViewHistory, type ViewHistory } from "@ryot-io/plugin-ui-sdk";
import { createListeners } from "@ryot-io/ts-utils/listeners";

import { type PluginScreen, reconcileStack, type ResolvePluginScreen } from "./stack";

export type PluginNavigationEntry = {
	readonly key: string;
	readonly index: number;
	readonly location: PluginLogicalLocation;
};

export type PluginNavigationSnapshot = PluginViewportInsets & {
	readonly compact: boolean;
	readonly edgeBack: boolean;
	readonly leading: PluginLeadingIntent;
	readonly screens: readonly PluginScreen[];
	readonly entry: undefined | PluginNavigationEntry;
	readonly transition: undefined | PluginNavigationTransition;
};

export type PluginNavigationController = PluginNavigationStore & {
	readonly clear: () => void;
	readonly completeTransition: (id: number) => void;
	readonly setViewport: (insets: PluginViewportInsets) => void;
	readonly replaceDocument: (resolve: ResolvePluginScreen) => void;
	readonly setLocation: (location: PluginNavigationLocation) => PluginNavigationSnapshot;
};

export type PluginRouterNavigation = PluginNavigationStore & {
	readonly back: () => void;
	readonly openDrawer: () => void;
	readonly completeTransition: (id: number) => void;
	readonly publishContentHeight: (height: number) => void;
	readonly publishTitle: (title: null | DisplayText) => void;
	readonly registerShortcut: (shortcut: string, press: () => void) => () => void;
};

type PluginViewportInsets = Omit<PluginBridgeViewport, "type">;

type PluginNavigationTransition = {
	readonly id: number;
	readonly leaving: PluginScreen;
	readonly incoming: string | undefined;
};

type PluginNavigationLocation = {
	readonly compact: boolean;
	readonly edgeBack: boolean;
	readonly leading: PluginLeadingIntent;
	readonly entry: PluginNavigationEntry;
};

type PluginNavigationStore = {
	/** Scroll offsets by screen view, kept across document replacements in one frame session. */
	readonly views: ViewHistory<number>;
	readonly getSnapshot: () => PluginNavigationSnapshot;
	readonly subscribe: (listener: () => void) => () => void;
};

const initialSnapshot = (insets: PluginViewportInsets): PluginNavigationSnapshot => ({
	...insets,
	screens: [],
	compact: false,
	edgeBack: false,
	leading: "none",
	entry: undefined,
	transition: undefined,
});

export const createPluginNavigationStore = (
	resolve: ResolvePluginScreen,
	initialInsets: PluginViewportInsets = { safeAreaTop: 0, safeAreaBottom: 0 },
): PluginNavigationController => {
	const listeners = createListeners();
	let nextTransitionId = 0;
	let snapshot = initialSnapshot(initialInsets);
	let resolver = resolve;
	const views = createViewHistory<number>();

	const viewportOf = ({ inlineBox, safeAreaTop, safeAreaBottom }: PluginViewportInsets) => ({
		safeAreaTop,
		safeAreaBottom,
		...(inlineBox === undefined ? {} : { inlineBox }),
	});

	const emit = (next: PluginNavigationSnapshot) => {
		snapshot = next;
		listeners.notify();
	};

	return {
		views,
		getSnapshot: () => snapshot,
		subscribe: listeners.subscribe,
		clear: () => emit(initialSnapshot(viewportOf(snapshot))),
		replaceDocument: (next) => {
			resolver = next;
			emit(initialSnapshot(viewportOf(snapshot)));
		},
		completeTransition: (id) => {
			if (snapshot.transition?.id === id) {
				emit({ ...snapshot, transition: undefined });
			}
		},
		setViewport: (viewport) => {
			const { inlineBox: _, ...rest } = snapshot;
			if (
				snapshot.safeAreaTop !== viewport.safeAreaTop ||
				snapshot.safeAreaBottom !== viewport.safeAreaBottom ||
				snapshot.inlineBox !== viewport.inlineBox
			) {
				emit({ ...rest, ...viewport });
			}
		},
		setLocation: ({ entry, compact, leading, edgeBack }) => {
			const previousTop = snapshot.screens.at(-1);
			const result = reconcileStack(snapshot.screens, entry, resolver);
			const transition =
				compact && result.transition === "pop" && previousTop !== undefined
					? {
							leaving: previousTop,
							id: (nextTransitionId += 1),
							incoming: result.stack.at(-1)?.key,
						}
					: undefined;
			const next = {
				entry,
				compact,
				leading,
				edgeBack,
				transition,
				screens: result.stack,
				...viewportOf(snapshot),
			};
			emit(next);
			return next;
		},
	};
};
