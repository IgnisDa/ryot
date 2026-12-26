import type { Message } from "@ryot-io/i18n/message";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Array, Effect } from "effect";
import { useEffect, useRef, useState } from "react";

import type { RyotClient } from "../client/client";
import type { RyotClientError } from "../client/errors";
import { useRyot, useRyotSchedule } from "../queries/provider";
import type { useEntitySelection } from "./selection";

export type BulkBatch = {
	readonly submittedAt: string;
	readonly entityIds: EntityIds;
	readonly idempotencyKey: string;
};

export type BulkRunStatus =
	| { readonly phase: "choosing" | "preparing" }
	| (BulkProgress & { readonly phase: "writing" })
	| {
			readonly phase: "failed";
			readonly prepared: boolean;
			readonly progress: undefined | BulkProgress;
	  };

export type BrowserBulkAction = {
	readonly icon: string;
	readonly label: Message;
	readonly danger?: boolean | undefined;
	/** What is lost; set to have the person confirm the action first. */
	readonly warning?: Message | undefined;
} & (
	| {
			readonly kind: "screen";
			/** Returns whether the person went through with it. */
			readonly open: (entityIds: EntityIds) => Effect.Effect<boolean, RyotClientError>;
	  }
	| {
			readonly kind: "batches";
			readonly batchSize: number;
			/** Must accept the same batch again after a failure without applying it twice. */
			readonly write: (batch: BulkBatch) => Effect.Effect<void, RyotClientError>;
	  }
);

type EntityIds = readonly [string, ...string[]];

type BulkProgress = { readonly total: number; readonly finished: number };

type BulkRun = {
	readonly failure: () => BulkRunStatus;
	/** Does what is left and returns whether it finished; after a failure it can be performed again. */
	readonly perform: (
		report: (status: BulkRunStatus) => void,
	) => Effect.Effect<boolean, Error | RyotClientError>;
};

const bulkBatches = (entityIds: EntityIds, size: number, now: number): readonly BulkBatch[] => {
	const submittedAt = new Date(now).toISOString();
	return Array.chunksOf(entityIds, size).map((batch) => ({
		submittedAt,
		entityIds: batch,
		idempotencyKey: createUuid(),
	}));
};

const createBulkRun = (
	client: RyotClient,
	action: BrowserBulkAction,
	input: { readonly now: () => number; readonly readIds: Effect.Effect<readonly string[], Error> },
): BulkRun => {
	let finished = 0;
	let selected: undefined | EntityIds;
	let batches: undefined | readonly BulkBatch[];
	const read = Effect.gen(function* () {
		const [first, ...rest] = yield* input.readIds;
		selected = first === undefined ? undefined : [first, ...rest];
		return selected;
	});
	const progress = () =>
		batches && {
			total: batches.reduce((total, { entityIds }) => total + entityIds.length, 0),
			finished: batches
				.slice(0, finished)
				.reduce((total, { entityIds }) => total + entityIds.length, 0),
		};
	return {
		failure: () => ({ phase: "failed", progress: progress(), prepared: selected !== undefined }),
		perform: Effect.fnUntraced(function* (report) {
			if (selected === undefined) {
				report({ phase: "preparing" });
			}
			const entityIds = selected ?? (yield* read);
			if (entityIds === undefined) {
				return false;
			}
			if (action.kind === "screen") {
				report({ phase: "choosing" });
				return yield* action.open(entityIds);
			}
			batches ??= bulkBatches(entityIds, action.batchSize, input.now());
			const remaining = batches.slice(finished);
			yield* Effect.forEach(
				remaining,
				(batch) => {
					const current = progress();
					if (current) {
						report({ phase: "writing", ...current });
					}
					return Effect.tap(
						action.write(batch),
						Effect.sync(() => {
							finished += 1;
						}),
					);
				},
				{ discard: true },
			).pipe(Effect.ensuring(client.mutationCompleted.refresh));
			return true;
		}),
	};
};

/**
 * One bulk action over the selection it started with. Refreshing after a partial write can reset the
 * selection, so the run keeps its own items and stays retryable until the person selects again.
 */
export const useBulkRun = (selecting: ReturnType<typeof useEntitySelection>) => {
	const ryot = useRyot();
	const schedule = useRyotSchedule();
	const run = useRef<BulkRun>(undefined);
	const running = useRef(false);
	const interrupt = useRef<undefined | (() => void)>(undefined);
	const [status, setStatus] = useState<BulkRunStatus>();
	useEffect(() => () => interrupt.current?.(), []);
	const forget = () => {
		run.current = undefined;
		setStatus(undefined);
	};
	const perform = (current: BulkRun) => {
		if (running.current) {
			return;
		}
		running.current = true;
		run.current = current;
		interrupt.current = schedule.run(
			current.perform(setStatus).pipe(
				Effect.match({
					onFailure: () => setStatus(current.failure()),
					onSuccess: (completed) => {
						forget();
						if (completed) {
							selecting.exit();
						}
					},
				}),
			),
			() => {
				running.current = false;
			},
		);
	};
	return {
		status,
		retry: () => {
			if (run.current) {
				perform(run.current);
			}
		},
		exit: () => {
			interrupt.current?.();
			forget();
			selecting.exit();
		},
		/** Selecting again gives up a failed run; a selection being acted on can't change. */
		reselect: (change: () => void) => {
			if (!running.current) {
				forget();
				change();
			}
		},
		start: (action: BrowserBulkAction, readIds: Effect.Effect<readonly string[], Error>) =>
			perform(createBulkRun(ryot, action, { readIds, now: schedule.now })),
	};
};
