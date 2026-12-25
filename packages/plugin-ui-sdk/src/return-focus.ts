import type { RefObject } from "react";

/**
 * Gives focus back to `trigger` once a surface closes. In a frame, a window of the page around it may
 * have taken the focus by then; the trigger gets it when that window gives it back.
 */
export const returnFocusTo = (trigger: undefined | RefObject<null | HTMLElement>) => {
	const target = trigger?.current ?? true;
	if (window.parent === window || document.hasFocus()) {
		return target;
	}
	if (target !== true) {
		window.addEventListener("focus", () => target.focus(), { once: true });
	}
	return false;
};
