import type { ContractRequest } from "@ryot-io/contract/client";
import type { Journal } from "@ryot-io/contract/modules/applications/history";
import type { CaptureForm } from "@ryot-io/contract/modules/applications/schemas";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";
import {
	type PluginOperationDispatchOutcome,
	PluginOperationsService,
} from "#/modules/pages/bridge/operations";
import type { CaptureRequest } from "#/modules/trackers/capture-questions";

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

export const questionsMutation = createRyotHostMutation<
	CaptureRequest,
	null | CaptureForm,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.captureForm(hostServices.scope, { payload: input }),
	{ hostServices: KernelHostServices },
);

export type JournalInvocation = Omit<
	Parameters<PluginOperationsService["Service"]["invoke"]>[0],
	"scope"
>;
export const invokeMutation = createRyotHostMutation<
	JournalInvocation,
	PluginOperationDispatchOutcome,
	KernelHostServices,
	never
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(PluginOperationsService)
			.invoke({ ...input, scope: hostServices.scope })
			.pipe(
				Effect.tap((result) =>
					result.outcome === "success" ? client.mutationCompleted.refresh : Effect.void,
				),
			),
	{ hostServices: KernelHostServices },
);

export const noteKeyQuery = createRyotHostQuery<void, string, KernelHostServices, never>(
	({ hostServices }) => Effect.succeed(journalDraftKey(hostServices.scope)),
	{ hostServices: KernelHostServices },
);
