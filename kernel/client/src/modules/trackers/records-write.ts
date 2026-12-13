import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useRef, useState } from "react";

import {
	type TrackerWriteInput,
	type TrackerWriteResult,
	writeTrackerMutation,
} from "./records-service";
import { type TrackerEditFailure, trackerEditFailure } from "./service";

export type RecordChange = TrackerWriteInput["change"];

const failureMessages: Readonly<Record<Exclude<TrackerEditFailure["kind"], "rejected">, Message>> =
	{
		expired: kernelMessage("client.records.write.failed"),
		changed: kernelMessage("client.records.write.changed"),
		unknown: kernelMessage("client.records.write.unconfirmed"),
		unavailable: kernelMessage("client.records.write.unavailable"),
	};

export const recordFailureMessage = (failure: TrackerEditFailure) =>
	failure.kind === "rejected" ? failure.reason : failureMessages[failure.kind];

export function useRecordWrite(
	scope: { readonly trackerId: string; readonly expectedRevision: number },
	options: {
		/** Writes sent earlier without a confirmed outcome, retried exactly. */
		readonly pending?: readonly TrackerWriteInput[];
		readonly onConfirmed?: (write: TrackerWriteInput) => void;
		readonly onPending?: (writes: readonly TrackerWriteInput[]) => void;
	} = {},
) {
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(writeTrackerMutation);
	const resumed = options.pending ?? [];
	const queue = useRef<null | TrackerWriteInput[]>(resumed.length > 0 ? [...resumed] : null);
	const [failure, setFailure] = useState<null | TrackerEditFailure>(
		resumed.length > 0 ? { kind: "unknown" } : null,
	);
	const submit = (
		changes: () => readonly RecordChange[],
		onSaved: (result: TrackerWriteResult) => void,
	) => {
		if (queue.current === null) {
			const submittedAt = new Date(schedule.now()).toISOString();
			queue.current = changes().map((change) => ({
				change,
				submittedAt,
				trackerId: scope.trackerId,
				idempotencyKey: createUuid(),
				expectedRevision: scope.expectedRevision,
			}));
			options.onPending?.([...queue.current]);
		}
		const pending = queue.current;
		setFailure(null);
		void Effect.runPromise(
			Effect.gen(function* () {
				let result: null | TrackerWriteResult = null;
				while (pending.length > 0) {
					const next = pending[0];
					result = yield* mutation.mutateEffect(next);
					pending.shift();
					options.onPending?.([...pending]);
					options.onConfirmed?.(next);
				}
				return result;
			}).pipe(
				Effect.match({
					onSuccess: (result) => {
						queue.current = null;
						if (result !== null) {
							onSaved(result);
						}
					},
					onFailure: (error) => {
						const next = trackerEditFailure(error);
						if (next.kind !== "unknown") {
							queue.current = null;
							options.onPending?.([]);
						}
						setFailure(next);
					},
				}),
			),
		);
	};
	return {
		submit,
		failure,
		pending: mutation.isPending,
		locked: mutation.isPending || failure?.kind === "unknown" || failure?.kind === "changed",
	};
}
