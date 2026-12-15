import type { ContractRequest } from "@ryot-io/contract/client";
import type { Journal } from "@ryot-io/contract/modules/applications/history";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

import { journalDraftKey } from "./journal-draft";

export const journalQuery = createRyotHostQuery<
	void,
	Journal,
	KernelHostServices,
	AuthenticatedApiError
>(({ hostServices }) => hostServices.runtime.runSync(ApplicationsApi).journal(hostServices.scope), {
	cancelOnUnmount: true,
	hostServices: KernelHostServices,
});

export type NoteInput = ContractRequest<"applications", "addJournalNote">["payload"];
export const noteMutation = createRyotHostMutation<
	NoteInput,
	void,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.addJournalNote(hostServices.scope, { payload: input })
			.pipe(Effect.andThen(client.mutationCompleted.refresh), Effect.asVoid),
	{ hostServices: KernelHostServices },
);

export const noteKeyQuery = createRyotHostQuery<void, string, KernelHostServices, never>(
	({ hostServices }) => Effect.succeed(journalDraftKey(hostServices.scope)),
	{ hostServices: KernelHostServices },
);
