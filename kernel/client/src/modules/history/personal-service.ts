import type {
	EraseNote,
	HistoryTarget,
	PersonalNotes,
} from "@ryot-io/contract/modules/applications/history";
import { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect, Option, Schema } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { type ApiScope, apiScopeKey } from "#/api/scope";
import { KernelHostServices } from "#/host-services";

import type { PersonalDraft } from "./personal-draft";

export const updateNotesMutation = createRyotHostMutation<
	PersonalNotes,
	PersonalNotes,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.updateNotes(hostServices.scope, { payload: input })
			.pipe(Effect.ensuring(client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export const eraseNoteMutation = createRyotHostMutation<
	typeof EraseNote.Type,
	{ readonly erased: true },
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.eraseNote(hostServices.scope, { payload: input })
			.pipe(Effect.ensuring(client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

const StoredDraft = Schema.fromJsonString(
	Schema.Struct({
		revision: Schema.Int,
		recordRevision: Schema.Int,
		fields: Schema.Array(TrackerField),
		edited: Schema.Record(
			Schema.String,
			Schema.NullOr(Schema.Union([Schema.String, Schema.Boolean, Schema.Array(Schema.String)])),
		),
		followUp: Schema.optionalKey(
			Schema.NullOr(
				Schema.Struct({
					fieldId: Schema.String,
					optionId: Schema.String,
					days: Schema.NullOr(Schema.Int),
				}),
			),
		),
	}),
);
const decodeDraft = Schema.decodeUnknownOption(StoredDraft);
const encodeDraft = Schema.encodeOption(StoredDraft);

const draftKey = (scope: ApiScope, target: HistoryTarget) =>
	`ryot:personal-notes:${apiScopeKey(scope)}:${target.kind}:${target.id}`;

const sessionStore = () => {
	try {
		return globalThis.sessionStorage;
	} catch {
		return undefined;
	}
};

const readDraft = (scope: ApiScope, target: HistoryTarget): null | PersonalDraft => {
	try {
		const raw = sessionStore()?.getItem(draftKey(scope, target));
		if (raw === null || raw === undefined) {
			return null;
		}
		return Option.match(decodeDraft(raw), {
			onNone: () => null,
			onSome: (stored) => ({
				...stored,
				edited: Object.fromEntries(
					Object.entries(stored.edited).map(([id, value]) => [id, value ?? undefined]),
				),
			}),
		});
	} catch {
		return null;
	}
};

const writeDraft = (scope: ApiScope, target: HistoryTarget, draft: null | PersonalDraft) => {
	try {
		const store = sessionStore();
		if (draft === null) {
			store?.removeItem(draftKey(scope, target));
			return;
		}
		const stored = {
			...draft,
			edited: Object.fromEntries(
				Object.entries(draft.edited).map(([id, value]) => [id, value ?? null]),
			),
		};
		Option.map(encodeDraft(stored), (raw) => store?.setItem(draftKey(scope, target), raw));
	} catch {
		// Without session storage the draft still lasts until this page is reloaded.
	}
};

export const personalDraftQuery = createRyotHostQuery<
	HistoryTarget,
	null | PersonalDraft,
	KernelHostServices,
	never
>(({ input, hostServices }) => Effect.sync(() => readDraft(hostServices.scope, input)), {
	cancelOnUnmount: true,
	hostServices: KernelHostServices,
});

export const keepPersonalDraftMutation = createRyotHostMutation<
	{ readonly target: HistoryTarget; readonly draft: null | PersonalDraft },
	void,
	KernelHostServices,
	never
>(
	({ input, hostServices }) =>
		Effect.sync(() => writeDraft(hostServices.scope, input.target, input.draft)),
	{ hostServices: KernelHostServices },
);
