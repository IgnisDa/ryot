import type { PluginBridgeInlineBox } from "@ryot-io/plugin-client-contract";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { PluginBridgeHostHandlers, PluginBridgeSession } from "#/modules/pages/bridge/session";
import { useSafeAreaInsets } from "#/modules/shell/safe-area";

/** Long enough for a closing overlay to finish its transition before its frame shrinks. */
const OVERLAY_EXIT_MS = 200;

/** Where the inline frame's space sits in the window, and which part its scroll area shows. */
const inlineBoxOf = (space: HTMLElement): Omit<PluginBridgeInlineBox, "height"> => {
	const { top, left, width } = space.getBoundingClientRect();
	let visibleTop = 0;
	let visibleBottom = window.innerHeight;
	for (let parent = space.parentElement; parent !== null; parent = parent.parentElement) {
		if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) {
			const bounds = parent.getBoundingClientRect();
			const header = parent.querySelector('[data-scroll-obstruction="top"]');
			visibleTop = Math.max(visibleTop, bounds.top, header?.getBoundingClientRect().bottom ?? 0);
			visibleBottom = Math.min(visibleBottom, bounds.bottom);
		}
	}
	return { top, left, width, visibleTop, visibleBottom };
};

/**
 * Grows an inline frame over the window while the page in it has something open, keeping its content
 * where it was, and sends the page its viewport.
 */
export function useInlineExpansion(input: {
	readonly open: boolean;
	readonly contentHeight: number;
	readonly frame: RefObject<null | HTMLIFrameElement>;
	readonly viewport: PluginBridgeHostHandlers["viewport"];
	readonly bridge: RefObject<undefined | PluginBridgeSession>;
}) {
	const { open, frame, bridge, viewport, contentHeight } = input;
	const windowInsets = useSafeAreaInsets();
	const inlineSpace = useRef<HTMLDivElement>(null);
	const [expanded, setExpanded] = useState(false);
	if (open && !expanded) {
		setExpanded(true);
	}
	useEffect(() => {
		if (open || !expanded) {
			return undefined;
		}
		const timeout = window.setTimeout(() => setExpanded(false), OVERLAY_EXIT_MS);
		return () => window.clearTimeout(timeout);
	}, [expanded, open]);
	useLayoutEffect(() => {
		const space = inlineSpace.current;
		if (!expanded || space === null) {
			bridge.current?.sendViewport(viewport);
			return undefined;
		}
		const send = () =>
			bridge.current?.sendViewport({
				...windowInsets,
				inlineBox: { ...inlineBoxOf(space), height: contentHeight },
			});
		send();
		// Old WebViews have no popovers; there the fixed frame still covers what it can.
		if (
			typeof frame.current?.showPopover === "function" &&
			!frame.current.matches(":popover-open")
		) {
			frame.current.showPopover();
		}
		window.addEventListener("resize", send);
		return () => window.removeEventListener("resize", send);
	}, [frame, bridge, expanded, contentHeight, windowInsets, viewport]);

	return { expanded, inlineSpace };
}
