import type { StorageArea } from "./store";

export const memoryArea = (): StorageArea => {
	const values = new Map<string, unknown>();
	return {
		clear: () => {
			values.clear();
			return Promise.resolve();
		},
		get: (key) => Promise.resolve({ [key]: structuredClone(values.get(key)) }),
		set: (key, value) => {
			values.set(key, structuredClone(value));
			return Promise.resolve();
		},
	};
};
