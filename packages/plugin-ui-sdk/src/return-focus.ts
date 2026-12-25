import type { RefObject } from "react";

/** Whether something outside `surface` holds the focus, such as a field its closing item went to. */
export const focusLeft = (surface: RefObject<null | HTMLElement>) => {
	const active = document.activeElement;
	return (
		active !== null &&
		active !== document.body &&
		surface.current !== null &&
		!surface.current.contains(active)
	);
};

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
