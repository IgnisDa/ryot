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

let waiting: undefined | (() => void);

/** Drops a trigger still waiting for the window's focus, once something newer decides where it goes. */
export const forgetFocusReturn = () => {
	if (waiting !== undefined) {
		window.removeEventListener("focus", waiting);
		waiting = undefined;
	}
};

/**
 * Gives focus back to `trigger` once a surface closes. In a frame, a window of the page around it may
 * have taken the focus by then; the trigger gets it when that window gives it back.
 */
export const returnFocusTo = (trigger: undefined | RefObject<null | HTMLElement>) => {
	forgetFocusReturn();
	const target = trigger?.current ?? true;
	if (window.parent === window || document.hasFocus()) {
		return target;
	}
	if (target !== true) {
		waiting = () => {
			forgetFocusReturn();
			target.focus();
		};
		window.addEventListener("focus", waiting);
	}
	return false;
};
