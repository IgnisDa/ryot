export type BackInterceptors = {
	readonly run: () => boolean;
	/** Answers a history step back: true when it closed something instead, so the page stays. */
	readonly stopsStepBack: () => boolean;
	/** Makes the app's own step back, which closes nothing on the way. */
	readonly leave: (back: () => void) => void;
	/** Calls back whenever something Back can close opens. */
	readonly subscribe: (opened: () => void) => () => void;
	readonly register: (
		interceptor: () => boolean,
		options?: { readonly popover?: boolean; readonly priority?: "iframe" | "kernel" },
	) => () => void;
};

export function createBackInterceptors(): BackInterceptors {
	const interceptors: Array<{
		readonly run: () => boolean;
		readonly priority: "iframe" | "kernel";
	}> = [];
	const listeners = new Set<() => void>();
	let leaving = false;
	let steppingBack = false;
	const takeLeaving = () => {
		const was = leaving;
		leaving = false;
		return was;
	};
	const run = () => {
		const snapshot = [...interceptors].sort((left, right) => {
			if (left.priority === right.priority) {
				return 0;
			}
			return left.priority === "iframe" ? -1 : 1;
		});
		for (let index = snapshot.length - 1; index >= 0; index -= 1) {
			if (snapshot[index]?.run()) {
				return true;
			}
		}
		return false;
	};
	return {
		run,
		subscribe: (opened) => {
			listeners.add(opened);
			return () => {
				listeners.delete(opened);
			};
		},
		leave: (back) => {
			leaving = true;
			// An overlay that closes by leaving its own history entry gets there with the step under way.
			if (!steppingBack) {
				back();
			}
		},
		stopsStepBack: () => {
			if (takeLeaving()) {
				return false;
			}
			steppingBack = true;
			try {
				const closed = run();
				return !takeLeaving() && closed;
			} finally {
				steppingBack = false;
				leaving = false;
			}
		},
		register: (interceptor, options) => {
			const registered = { run: interceptor, priority: options?.priority ?? "kernel" };
			interceptors.push(registered);
			for (const opened of listeners) {
				opened();
			}
			return () => {
				const index = interceptors.indexOf(registered);
				if (index !== -1) {
					interceptors.splice(index, 1);
				}
			};
		},
	};
}
