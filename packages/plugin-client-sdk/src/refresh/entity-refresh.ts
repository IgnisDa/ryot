import * as Effect from "effect/Effect";

import type { EntityUpdate } from "../client/adapter";
import { RyotClientError } from "../client/errors";
import type { RyotSchedule } from "../schedule";

export const entityTransport = <A>(run: () => A) => {
	try {
		return run();
	} catch (error) {
		if (
			!(error instanceof RyotClientError) ||
			(error.reason !== "transport" && error.reason !== "disposed")
		) {
			throw error;
		}
		return undefined;
	}
};

const mergeUpdate = (updates: Map<string, EntityUpdate>, update: EntityUpdate) => {
	const previous = updates.get(update.entityId);
	if (
		update.reason !== "enrichment-updated" ||
		previous === undefined ||
		previous.reason === "enrichment-updated"
	) {
		updates.set(update.entityId, update);
	}
};

const complete = (finished: ReadonlyArray<() => void>) => {
	for (const resume of finished) {
		resume();
	}
};

export const createEntityRefresh = <E>(
	schedule: RyotSchedule,
	refresh: (updates: readonly EntityUpdate[]) => Effect.Effect<void, E>,
) => {
	let running = false;
	let blocked = false;
	let disposed = false;
	let cancel: undefined | (() => void);
	let interrupt: undefined | (() => void);
	let queued: undefined | Map<string, EntityUpdate>;
	let immediate = false;
	let completions: Array<() => void> = [];
	const requeue = (batch: readonly EntityUpdate[]) => {
		const restored = new Map(batch.map((update) => [update.entityId, update]));
		for (const update of queued?.values() ?? []) {
			mergeUpdate(restored, update);
		}
		queued = restored;
	};
	const arm = () => {
		if (disposed || queued === undefined || blocked || running || cancel !== undefined) {
			return;
		}
		const run = () => {
			cancel = undefined;
			if (disposed || blocked || running || queued === undefined) {
				return;
			}
			const batch = [...queued.values()];
			let finished = completions;
			completions = [];
			const ready = immediate;
			queued = undefined;
			immediate = false;
			running = true;
			interrupt = schedule.run(
				Effect.asVoid(
					Effect.exit(
						Effect.suspend(() => {
							if (disposed) {
								return Effect.void;
							}
							if (blocked) {
								requeue(batch);
								immediate ||= ready;
								completions = [...finished, ...completions];
								finished = [];
								return Effect.void;
							}
							return refresh(batch);
						}),
					),
				),
				() => {
					interrupt = undefined;
					running = false;
					complete(finished);
					arm();
				},
			);
		};
		if (immediate) {
			run();
		} else {
			cancel = schedule.after(250, run);
		}
	};
	const hintNow = () => {
		queued ??= new Map();
		immediate = true;
		cancel?.();
		cancel = undefined;
		arm();
	};
	return {
		hintNow,
		block: (value: boolean) => {
			blocked = value;
			arm();
		},
		hint: (update?: EntityUpdate) => {
			queued ??= new Map();
			if (update !== undefined) {
				mergeUpdate(queued, update);
			}
			arm();
		},
		dispose: () => {
			disposed = true;
			queued = undefined;
			cancel?.();
			interrupt?.();
			const finished = completions;
			completions = [];
			complete(finished);
		},
		refreshNow: Effect.callback<void>((resume) => {
			if (disposed) {
				resume(Effect.void);
				return Effect.void;
			}
			const completion = () => resume(Effect.void);
			completions.push(completion);
			hintNow();
			return Effect.sync(() => {
				completions = completions.filter((candidate) => candidate !== completion);
			});
		}),
	};
};
