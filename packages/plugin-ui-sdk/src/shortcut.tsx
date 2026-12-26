import { createListeners } from "@ryot-io/ts-utils/listeners";
import { type RegisterableHotkey, useHotkey } from "@tanstack/react-hotkeys";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffectEvent,
	useLayoutEffect,
	useState,
	useSyncExternalStore,
} from "react";

import { forgetFocusReturn } from "./return-focus";

type ShortcutScope = { readonly parent?: ShortcutScope };
type OverlayEntry = { readonly scope: ShortcutScope; readonly back?: undefined | (() => void) };

const rootScope: ShortcutScope = {};
const listeners = createListeners();
const overlays: OverlayEntry[] = [];

export const ShortcutScopeContext = createContext(rootScope);
export type OverlayBackAdapter = {
	/** `popover` marks what leaves the screen in use, so it does not count as covering it. */
	readonly register: (dismiss: () => boolean, options: { readonly popover: boolean }) => () => void;
};
const OverlayBackContext = createContext<undefined | OverlayBackAdapter>(undefined);

export function OverlayBackProvider(props: {
	readonly children: ReactNode;
	readonly adapter: OverlayBackAdapter;
}) {
	const parent = useContext(OverlayBackContext);
	return <OverlayBackContext value={parent ?? props.adapter}>{props.children}</OverlayBackContext>;
}

const notify = () => {
	listeners.notify();
};

const subscribe = listeners.subscribe;

const contains = (scope: ShortcutScope, candidate: ShortcutScope) => {
	for (let current = candidate.parent; current !== undefined; current = current.parent) {
		if (current === scope) {
			return true;
		}
	}
	return false;
};

const topOverlay = () =>
	overlays.reduce<undefined | OverlayEntry>((top, entry) => {
		if (top === undefined || contains(top.scope, entry.scope)) {
			return entry;
		}
		return contains(entry.scope, top.scope) ? top : entry;
	}, undefined);

const topScope = () => topOverlay()?.scope ?? rootScope;

export const dismissTopOverlay = () => {
	const back = topOverlay()?.back;
	if (back === undefined) {
		return false;
	}
	back();
	return true;
};

export function useShortcut(
	key: RegisterableHotkey,
	handler: () => void,
	options?: { readonly enabled?: boolean; readonly capture?: boolean },
) {
	const scope = useContext(ShortcutScopeContext);
	const isActive = useSyncExternalStore(subscribe, () => topScope() === scope);

	useHotkey(key, handler, {
		stopPropagation: false,
		conflictBehavior: "allow",
		capture: options?.capture ?? false,
		enabled: (options?.enabled ?? true) && isActive,
	});
}

/** Runs `onBack` in place of a Back press while `enabled`; an open overlay takes the press first. */
export function useBackGuard(enabled: boolean, onBack: () => void) {
	const adapter = useContext(OverlayBackContext);
	const handleBack = useEffectEvent(onBack);
	useLayoutEffect(
		() =>
			enabled
				? adapter?.register(
						() => {
							if (topOverlay() === undefined) {
								handleBack();
							} else {
								dismissTopOverlay();
							}
							return true;
						},
						{ popover: true },
					)
				: undefined,
		[adapter, enabled],
	);
}

/** `popover` marks a small surface, such as a menu, that leaves the screen around it in use. */
export function useOverlayScope(
	open: boolean,
	onBack?: () => void,
	{ popover = false }: { readonly popover?: boolean } = {},
) {
	const adapter = useContext(OverlayBackContext);
	const parent = useContext(ShortcutScopeContext);
	const [scope] = useState<ShortcutScope>(() => ({ parent }));
	const handleBack = useEffectEvent(() => onBack?.());
	const handlesBack = onBack !== undefined;

	useLayoutEffect(() => {
		if (!open) {
			return undefined;
		}
		const entry = { scope, back: handlesBack ? handleBack : undefined };
		overlays.push(entry);
		forgetFocusReturn();
		const unregister = handlesBack ? adapter?.register(dismissTopOverlay, { popover }) : undefined;
		notify();
		return () => {
			const index = overlays.lastIndexOf(entry);
			if (index !== -1) {
				overlays.splice(index, 1);
			}
			unregister?.();
			notify();
		};
	}, [adapter, handlesBack, open, popover, scope]);

	return { scope, isTop: () => topScope() === scope };
}
