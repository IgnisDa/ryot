import type { ApplicationArrangement } from "@ryot-io/contract/modules/applications/schemas";
import { useRyotMutation, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { arrangedDestinations } from "#/modules/shell/destinations";
import {
	addableDestinations,
	addKey,
	moveKey,
	removeKey,
	sameKeys,
} from "#/modules/shell/navigation-editor/draft";
import {
	editNavigationMutation,
	isNavigationConflict,
	type NavigationEdit,
} from "#/modules/shell/navigation-editor/service";

export type NavigationEditorFailure = "failed" | "changed";

export type NavigationEditorState = ReturnType<typeof useNavigationEditor>;

type Arrangement = typeof ApplicationArrangement.Type;

type Session = {
	readonly active: boolean;
	readonly revision: null | number;
	readonly keys: readonly string[];
	readonly initial: readonly string[];
};

type Intent =
	| { readonly kind: "undo"; readonly expectedRevision: number }
	| {
			readonly kind: "select";
			readonly expectedRevision: number;
			readonly selection: null | readonly string[];
	  };

const seed = (active: boolean, arrangement: undefined | Arrangement): Session => ({
	active,
	keys: arrangement?.active ?? [],
	initial: arrangement?.active ?? [],
	revision: arrangement?.revision ?? null,
});

const intentKey = (intent: Intent) => JSON.stringify(intent);

export function useNavigationEditor(props: {
	readonly active: boolean;
	readonly refetch: () => void;
	readonly arrangement: undefined | Arrangement;
}) {
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(editNavigationMutation);
	const pending = useRef<null | { readonly key: string; readonly edit: NavigationEdit }>(null);
	const [session, setSession] = useState(() => seed(props.active, props.arrangement));
	const [failure, setFailure] = useState<null | NavigationEditorFailure>(null);
	const [undoRevision, setUndoRevision] = useState<null | number>(null);
	const latest = props.arrangement;
	const isDirty = !sameKeys(session.keys, session.initial);

	if (session.active !== props.active) {
		setSession(seed(props.active, latest));
		setFailure(null);
		setUndoRevision(null);
	} else if (latest !== undefined && session.revision !== latest.revision && !isDirty) {
		setSession(seed(props.active, latest));
	}

	const edit = (next: (keys: readonly string[]) => readonly string[]) => {
		setUndoRevision(null);
		setSession((current) => ({ ...current, keys: next(current.keys) }));
	};

	const submit = (intent: Intent) => {
		const key = intentKey(intent);
		const submission: NavigationEdit =
			pending.current?.key === key
				? pending.current.edit
				: {
						...intent,
						idempotencyKey: createUuid(),
						submittedAt: new Date(schedule.now()).toISOString(),
					};
		pending.current = { key, edit: submission };
		setFailure(null);
		return mutation.mutateEffect(submission).pipe(
			Effect.match({
				onSuccess: (state) => {
					pending.current = null;
					return state;
				},
				onFailure: (error) => {
					if (isNavigationConflict(error)) {
						pending.current = null;
						setFailure("changed");
						props.refetch();
					} else {
						setFailure("failed");
					}
					return null;
				},
			}),
		);
	};

	const save = () => {
		if (!isDirty) {
			return Effect.succeed(true);
		}
		if (session.revision === null) {
			return Effect.succeed(false);
		}
		return Effect.map(
			submit({ kind: "select", selection: session.keys, expectedRevision: session.revision }),
			(state) => state !== null,
		);
	};

	const reset = () => {
		if (latest === undefined) {
			return;
		}
		void Effect.runPromise(
			submit({ kind: "select", selection: null, expectedRevision: latest.revision }).pipe(
				Effect.tap((state) =>
					Effect.sync(() => {
						if (state !== null) {
							setSession((current) => ({ ...current, keys: current.initial }));
							setUndoRevision(state.revision);
						}
					}),
				),
			),
		);
	};

	const undoReset = () => {
		if (undoRevision === null) {
			return;
		}
		void Effect.runPromise(
			submit({ kind: "undo", expectedRevision: undoRevision }).pipe(
				Effect.tap((state) =>
					Effect.sync(() => {
						if (state !== null) {
							setUndoRevision(null);
						}
					}),
				),
			),
		);
	};

	return {
		save,
		reset,
		failure,
		isDirty,
		undoReset,
		keys: session.keys,
		isSaving: mutation.isPending,
		isReady: latest !== undefined,
		canUndoReset: undoRevision !== null,
		add: (key: string) => edit((keys) => addKey(keys, key)),
		remove: (key: string) => edit((keys) => removeKey(keys, key)),
		canReset: latest !== undefined && (latest.selection !== null || isDirty),
		rows: latest === undefined ? [] : arrangedDestinations(latest, session.keys),
		addable: latest === undefined ? [] : addableDestinations(latest.catalog, session.keys),
		takeLatest: () => {
			setFailure(null);
			setSession(seed(props.active, latest));
		},
		move: (fromIndex: number, toIndex: number) => edit((keys) => moveKey(keys, fromIndex, toIndex)),
		keepMine: () => {
			if (latest !== undefined) {
				setFailure(null);
				setSession((current) => ({ ...current, revision: latest.revision }));
			}
		},
	};
}
