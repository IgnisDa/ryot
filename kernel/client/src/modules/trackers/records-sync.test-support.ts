import { act } from "@testing-library/react";

import type { RecordConnection } from "./records-sync";

export const testConnection = (initial: boolean) => {
	let online = initial;
	const listeners = new Set<() => void>();
	const connection: RecordConnection & { readonly set: (next: boolean) => void } = {
		online: () => online,
		set: (next) =>
			act(() => {
				online = next;
				listeners.forEach((changed) => changed());
			}),
		subscribe: (changed) => {
			listeners.add(changed);
			return () => void listeners.delete(changed);
		},
	};
	return connection;
};
