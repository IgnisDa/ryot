import type { SetupChange } from "@ryot-io/contract/modules/applications/changes";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import type { ActivityTrayEntry } from "@ryot-io/plugin-ui-sdk";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useRef, useSyncExternalStore } from "react";

import {
	revertChangeMutation,
	revertFailure,
	type RevertInput,
	sameSetupChange,
	type SetupChanges,
	type SetupChangeStatus,
} from "./service";

export function useUndoSetupChange() {
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(revertChangeMutation);
	const pending = useRef<null | RevertInput>(null);
	return (change: SetupChange) => {
		const input =
			pending.current !== null && sameSetupChange(pending.current.change, change)
				? pending.current
				: {
						change,
						idempotencyKey: createUuid(),
						submittedAt: new Date(schedule.now()).toISOString(),
					};
		pending.current = input;
		void Effect.runPromise(
			mutation.mutateEffect(input).pipe(
				Effect.match({
					onSuccess: () => {
						pending.current = null;
					},
					onFailure: (error) => {
						if (revertFailure(error) !== "unknown") {
							pending.current = null;
						}
					},
				}),
			),
		);
	};
}

const presentation = {
	failed: { timeout: 0, tone: "error", status: kernelMessage("client.setup-change.failed") },
	undoing: { timeout: 0, tone: "pending", status: kernelMessage("client.setup-change.undoing") },
	offered: { timeout: 8000, tone: "success", status: kernelMessage("client.setup-change.saved") },
	undone: { timeout: 4000, tone: "success", status: kernelMessage("client.setup-change.undone") },
	superseded: {
		timeout: 8000,
		tone: "warning",
		status: kernelMessage("client.setup-change.superseded"),
	},
} as const satisfies Record<SetupChangeStatus, unknown>;

export function useSetupChangeEntries(changes: SetupChanges["Service"]): ActivityTrayEntry[] {
	const t = useT();
	const undo = useUndoSetupChange();
	const tracked = useSyncExternalStore(changes.subscribe, changes.getSnapshot);
	if (tracked === null) {
		return [];
	}
	const { change, status } = tracked;
	const { tone, timeout } = presentation[status];
	return [
		{
			tone,
			timeout,
			title: t(change.description),
			status: t(presentation[status].status),
			source: t(kernelMessage("client.setup-change.source")),
			id: `setup-change:${change.applicationId}:${String(change.revision)}`,
			onDismiss: status === "undoing" ? undefined : () => changes.dismiss(change),
			action:
				status === "offered" || status === "failed"
					? { onClick: () => undo(change), label: t(kernelMessage("common.action.undo")) }
					: undefined,
		},
	];
}
