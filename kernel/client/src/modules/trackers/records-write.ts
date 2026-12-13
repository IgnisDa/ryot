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

export type RecordChange = {
	readonly change: TrackerWriteInput["change"];
	readonly onDone?: (result: TrackerWriteResult) => void;
};

const failureMessages: Readonly<Record<Exclude<TrackerEditFailure["kind"], "rejected">, Message>> =
	{
		expired: kernelMessage("client.records.write.failed"),
		changed: kernelMessage("client.records.write.changed"),
		unknown: kernelMessage("client.records.write.unconfirmed"),
		unavailable: kernelMessage("client.records.write.unavailable"),
	};

export const recordFailureMessage = (failure: TrackerEditFailure) =>
	failure.kind === "rejected" ? failure.reason : failureMessages[failure.kind];

/**
 * Submits record changes in order. An unconfirmed write keeps its submission key so trying again
 * cannot record it twice; other failures start fresh submissions on the next attempt.
 */
export function useRecordWrite(scope: {
	readonly trackerId: string;
	readonly expectedRevision: number;
}) {
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(writeTrackerMutation);
	const queue = useRef<null | Array<RecordChange & { readonly write: TrackerWriteInput }>>(null);
	const [failure, setFailure] = useState<null | TrackerEditFailure>(null);
	const submit = (
		changes: () => readonly RecordChange[],
		onSaved: (result: TrackerWriteResult) => void,
	) => {
		if (queue.current === null) {
			const submittedAt = new Date(schedule.now()).toISOString();
			queue.current = changes().map((entry) =>
				Object.assign(entry, {
					write: {
						submittedAt,
						change: entry.change,
						trackerId: scope.trackerId,
						idempotencyKey: createUuid(),
						expectedRevision: scope.expectedRevision,
					},
				}),
			);
		}
		const pending = queue.current;
		setFailure(null);
		void Effect.runPromise(
			Effect.gen(function* () {
				let result: null | TrackerWriteResult = null;
				while (pending.length > 0) {
					const next = pending[0];
					result = yield* mutation.mutateEffect(next.write);
					pending.shift();
					next.onDone?.(result);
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
