import { useEffect } from "react";

const PROPERTY = "--keyboard-inset";
const OPEN = "data-keyboard-open";

/** How much of the page the on-screen keyboard covers; a pinch zoom shrinks the viewport too but covers nothing. */
export const keyboardInset = (
	layoutHeight: number,
	visible: { readonly scale: number; readonly height: number },
) => Math.max(0, Math.round(layoutHeight - visible.height * visible.scale));

/**
 * Publishes the height of the on-screen keyboard as `--keyboard-inset`. Browsers lay the keyboard over
 * the page without resizing it, and only the top window can tell, so the shell shrinks itself and its
 * frames by this amount. `data-keyboard-open` marks the root meanwhile.
 */
export function useKeyboardInset() {
	useEffect(() => {
		const viewport = window.visualViewport;
		if (viewport === null) {
			return undefined;
		}
		const root = document.documentElement;
		const measure = () => {
			// Safari shrinks `innerHeight` with the visible part once it has panned; the root keeps its height.
			const inset = keyboardInset(root.clientHeight, viewport);
			root.style.setProperty(PROPERTY, `${inset}px`);
			root.toggleAttribute(OPEN, inset > 0);
			// The browser pans to a field the keyboard would cover. The shell has made room for it instead, so
			// the pan would only push the shell out of view.
			if (inset > 0 && viewport.offsetTop > 0 && root.scrollHeight <= root.clientHeight) {
				window.scrollTo(0, 0);
			}
		};
		measure();
		viewport.addEventListener("resize", measure);
		viewport.addEventListener("scroll", measure);
		return () => {
			viewport.removeEventListener("resize", measure);
			viewport.removeEventListener("scroll", measure);
			root.style.removeProperty(PROPERTY);
			root.removeAttribute(OPEN);
		};
	}, []);
}
