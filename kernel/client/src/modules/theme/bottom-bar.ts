import { createListeners } from "@ryot-io/ts-utils/listeners";

/** Whether the shell's tab bar is on screen, for what the system draws beneath it. */
export function createBottomBarStore() {
	const listeners = createListeners();
	let count = 0;
	return {
		isShown: () => count > 0,
		subscribe: listeners.subscribe,
		show: () => {
			count++;
			listeners.notify();
			return () => {
				count--;
				listeners.notify();
			};
		},
	};
}

export const bottomBar = createBottomBarStore();
