import type { ContractRequest } from "@ryot-io/contract/client";
import type { JournalMoment } from "@ryot-io/contract/modules/applications/history";
import { Effect } from "effect";

import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";

import { journalDraftKey } from "./journal-draft";

export const journalQuery = defineKernelQuery(
	({ hostServices }) => runHostGroup(hostServices, "applications", (group) => group.journal()),
	{ cancelOnUnmount: true },
);

/** What Search lists while it is open; an app of the person's own keeps no journal. */
export const recentMomentsQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<boolean>) =>
		input
			? runHostGroup(hostServices, "applications", (group) => group.journal()).pipe(
					Effect.map(({ recent }) => recent),
					Effect.orElseSucceed((): readonly JournalMoment[] => []),
				)
			: Effect.succeed<readonly JournalMoment[]>([]),
	{ cancelOnUnmount: true },
);

export type NoteInput = ContractRequest<"applications", "addJournalNote">["payload"];
export const noteMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<NoteInput>) =>
		runHostGroup(hostServices, "applications", (group) =>
			group.addJournalNote({ payload: input }),
		).pipe(Effect.andThen(client.mutationCompleted.refresh), Effect.asVoid),
);

export const noteKeyQuery = defineKernelQuery(({ hostServices }) =>
	Effect.succeed(journalDraftKey(hostServices.scope)),
);
