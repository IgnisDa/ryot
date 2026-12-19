export const createListeners = <Args extends readonly unknown[] = []>() => {
	const listeners = new Set<(...args: Args) => void>();
	return {
		clear: () => listeners.clear(),
		notify: (...args: Args) => {
			for (const listener of listeners) {
				listener(...args);
			}
		},
		subscribe: (listener: (...args: Args) => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
};
