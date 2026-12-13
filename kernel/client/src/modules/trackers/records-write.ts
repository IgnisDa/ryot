import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
	type TrackerWriteInput,
	type TrackerWriteResult,
	writeTrackerMutation,
} from "./records-service";
import { photoFailure, photosWaiting, useOnline, usePhotoGate } from "./records-sync";
import { type TrackerEditFailure, trackerEditFailure } from "./service";

export type RecordChange = TrackerWriteInput["change"];
export type RecordFailure = TrackerEditFailure | { readonly kind: "photos" };

const failureMessages: Readonly<Record<Exclude<RecordFailure["kind"], "rejected">, Message>> = {
	expired: kernelMessage("client.records.write.failed"),
	changed: kernelMessage("client.records.write.changed"),
	unknown: kernelMessage("client.records.write.unconfirmed"),
	photos: kernelMessage("client.records.entry.photos-unsettled"),
	unavailable: kernelMessage("client.records.write.unavailable"),
};

export const recordFailureMessage = (failure: RecordFailure) =>
	failure.kind === "rejected" ? failure.reason : failureMessages[failure.kind];

export function useRecordWrite(
	scope: { readonly trackerId: string; readonly expectedRevision: number },
	options: {
		readonly pending?: readonly TrackerWriteInput[];
		readonly onFailure?: (failure: RecordFailure) => void;
		readonly onConfirmed?: (write: TrackerWriteInput) => void;
		readonly onPending?: (writes: readonly TrackerWriteInput[]) => void;
	} = {},
) {
	const schedule = useRyotSchedule();
	const online = useOnline();
	const ready = usePhotoGate();
	const mutation = useRyotMutation(writeTrackerMutation);
	const resumed = options.pending ?? [];
	const queue = useRef<null | TrackerWriteInput[]>(resumed.length > 0 ? [...resumed] : null);
	const [sending, setSending] = useState(false);
	const [failure, setFailure] = useState<null | RecordFailure>(
		resumed.length > 0 ? { kind: "unknown" } : null,
	);
	const saved = useRef<null | ((result: TrackerWriteResult) => void)>(null);
	const submit = (
		changes: () => readonly RecordChange[],
		onSaved: (result: TrackerWriteResult) => void,
		expectedRevision = scope.expectedRevision,
	) => {
		if (queue.current === null) {
			const submittedAt = new Date(schedule.now()).toISOString();
			queue.current = changes().map((change) => ({
				change,
				submittedAt,
				expectedRevision,
				trackerId: scope.trackerId,
				idempotencyKey: createUuid(),
			}));
			options.onPending?.([...queue.current]);
		}
		const pending = queue.current;
		saved.current = onSaved;
		if (!online) {
			setFailure({ kind: "unknown" });
			return;
		}
		setFailure(null);
		setSending(true);
		void Effect.runPromise(
			Effect.gen(function* () {
				let result: null | TrackerWriteResult = null;
				while (pending.length > 0) {
					const next = pending[0];
					if (!(yield* ready(next))) {
						return yield* Effect.fail(photosWaiting);
					}
					result = yield* mutation.mutateEffect(next);
					pending.shift();
					options.onPending?.([...pending]);
					options.onConfirmed?.(next);
				}
				return result;
			}).pipe(
				Effect.ensuring(Effect.sync(() => setSending(false))),
				Effect.match({
					onSuccess: (result) => {
						queue.current = null;
						if (result !== null) {
							onSaved(result);
						}
					},
					onFailure: (error) => {
						const next: RecordFailure =
							error === photosWaiting ? photoFailure(online) : trackerEditFailure(error);
						if (next.kind !== "unknown") {
							queue.current = null;
							options.onPending?.([]);
						}
						setFailure(next);
						options.onFailure?.(next);
					},
				}),
			),
		);
	};
	const resume = useEffectEvent(() => {
		if (queue.current !== null && saved.current !== null && !sending) {
			submit(() => [], saved.current);
		}
	});
	useEffect(() => {
		if (online) {
			resume();
		}
	}, [online]);
	return {
		submit,
		online,
		failure,
		pending: sending,
		clear: () => setFailure(null),
		locked: sending || failure?.kind === "unknown" || failure?.kind === "changed",
	};
}
