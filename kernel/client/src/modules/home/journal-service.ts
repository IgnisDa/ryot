import type { ContractRequest } from "@ryot-io/contract/client";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
} from "#/host-services";

import { journalDraftKey } from "./journal-draft";

export const journalQuery = defineKernelQuery(
	({ hostServices }) => hostServices.runtime.runSync(ApplicationsApi).journal(hostServices.scope),
	{ cancelOnUnmount: true },
);

export type NoteInput = ContractRequest<"applications", "addJournalNote">["payload"];
export const noteMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<NoteInput>) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.addJournalNote(hostServices.scope, { payload: input })
			.pipe(Effect.andThen(client.mutationCompleted.refresh), Effect.asVoid),
);

export const noteKeyQuery = defineKernelQuery(({ hostServices }) =>
	Effect.succeed(journalDraftKey(hostServices.scope)),
);
