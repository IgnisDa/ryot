import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";
import {
	createContext,
	useContext,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";

import { flushQueuedPhotosMutation } from "./photo-queue";
import {
	keepTrackerDraftMutation,
	type TrackerWriteInput,
	writeTrackerMutation,
} from "./records-service";
import type { TrackerDraft } from "./records-storage";
import type { RecordFailure } from "./records-write";
import { trackerEditFailure } from "./service";

export type RecordConnection = {
	readonly online: () => boolean;
	readonly subscribe: (changed: () => void) => () => void;
};

const browserConnection: RecordConnection = {
	online: () => navigator.onLine,
	subscribe: (changed) => {
		globalThis.addEventListener("online", changed);
		globalThis.addEventListener("offline", changed);
		return () => {
			globalThis.removeEventListener("online", changed);
			globalThis.removeEventListener("offline", changed);
		};
	},
};

export const RecordConnectionContext = createContext<RecordConnection>(browserConnection);

export function useOnline() {
	const connection = useContext(RecordConnectionContext);
	return useSyncExternalStore(connection.subscribe, connection.online, connection.online);
}

export const photosWaiting = { kind: "photos" } as const;

export const photoFailure = (online: boolean): RecordFailure =>
	online ? photosWaiting : { kind: "unknown" };

const photoIds = (write: TrackerWriteInput) =>
	write.change.kind === "entry"
		? Object.values(write.change.answers).flatMap((answer) =>
				typeof answer === "object" && "kind" in answer && answer.kind === "photos"
					? answer.ids
					: [],
			)
		: [];

export function usePhotoGate() {
	const flush = useRyotMutation(flushQueuedPhotosMutation);
	return (write: TrackerWriteInput) => {
		const ids = photoIds(write);
		return ids.length === 0
			? Effect.succeed(true)
			: Effect.map(flush.mutateEffect(ids), (waiting) => waiting.length === 0);
	};
}

export const confirmWrite = (draft: TrackerDraft, write: TrackerWriteInput): TrackerDraft => {
	const { change } = write;
	const item =
		change.kind === "item" && draft.item?.id === change.id
			? { ...draft.item, isNew: false }
			: draft.item;
	return { ...draft, item, pending: draft.pending.slice(1) };
};

export function useDraftSync(props: {
	readonly paused: boolean;
	readonly onSettled: () => void;
	readonly drafts: undefined | readonly TrackerDraft[];
}) {
	const online = useOnline();
	const write = useRyotMutation(writeTrackerMutation);
	const keep = useRyotMutation(keepTrackerDraftMutation);
	const ready = usePhotoGate();
	const tried = useRef(new Set<string>());
	const [sending, setSending] = useState<ReadonlySet<string>>(() => new Set());
	const mark = (entryId: string, active: boolean) =>
		setSending((current) => {
			const next = new Set(current);
			if (active) {
				next.add(entryId);
			} else {
				next.delete(entryId);
			}
			return next;
		});
	const send = (draft: TrackerDraft) => {
		let current = draft;
		const store = (next: null | TrackerDraft) =>
			keep.mutateEffect({ draft: next, entryId: draft.entryId });
		mark(draft.entryId, true);
		void Effect.runPromise(
			Effect.gen(function* () {
				for (const next of draft.pending) {
					if (!(yield* ready(next))) {
						return yield* Effect.fail(photosWaiting);
					}
					yield* write.mutateEffect(next);
					current = confirmWrite(current, next);
					if (current.pending.length > 0) {
						yield* store(current);
					}
				}
				return yield* store(null);
			}).pipe(
				Effect.catch((error) => {
					const failure =
						error === photosWaiting ? photoFailure(online) : trackerEditFailure(error);
					if (failure.kind === "unknown") {
						return store(current);
					}
					return store({
						...current,
						pending: [],
						...(failure.kind === "changed" ? { conflict: true } : {}),
					});
				}),
				Effect.ensuring(
					Effect.sync(() => {
						mark(draft.entryId, false);
						props.onSettled();
					}),
				),
			),
		);
	};
	const run = useEffectEvent(
		(connected: boolean, paused: boolean, drafts: undefined | readonly TrackerDraft[]) => {
			if (!connected || paused || drafts === undefined) {
				return;
			}
			for (const draft of drafts) {
				if (
					draft.pending.length > 0 &&
					draft.conflict !== true &&
					!tried.current.has(draft.entryId)
				) {
					tried.current.add(draft.entryId);
					send(draft);
				}
			}
		},
	);
	useEffect(() => {
		if (online) {
			tried.current.clear();
		}
	}, [online]);
	useEffect(() => run(online, props.paused, props.drafts), [online, props.paused, props.drafts]);
	return { online, sending };
}
