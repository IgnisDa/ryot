import type {
	Question,
	QuestionEdit,
	QuestionLibrary,
	QuestionResult,
	QuestionRun,
} from "@ryot-io/contract/modules/applications/questions";
import {
	createRyotHostMutation,
	createRyotHostQuery,
	paginationItems,
	useRyotInfiniteQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

export const libraryQuery = createRyotHostQuery<
	void,
	QuestionLibrary,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ hostServices }) =>
		hostServices.runtime.runSync(ApplicationsApi).questionLibrary(hostServices.scope),
	{ hostServices: KernelHostServices },
);

export const runQuestionQuery = createRyotHostQuery<
	typeof QuestionRun.Type,
	QuestionResult,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.runQuestion(hostServices.scope, { payload: input }),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const editQuestionsMutation = createRyotHostMutation<
	QuestionEdit,
	{ readonly revision: number },
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.editQuestions(hostServices.scope, { payload: input })
			.pipe(Effect.ensuring(client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export const resultRowKey = (row: QuestionResult["rows"][number]) =>
	JSON.stringify([row.label, ...row.evidence.map((evidence) => evidence.key)]);

const runInput = (question: Question, offset: number) =>
	offset === 0 ? { question } : { offset, question };

const nextOffset = (page: QuestionResult) => page.nextOffset;

export function useQuestionPages(question: Question) {
	const query = useRyotInfiniteQuery(runQuestionQuery, question, {
		initialPageParam: 0,
		getPageInput: runInput,
		getNextPageParam: nextOffset,
	});
	const rows = paginationItems(query.pages, (page) => page.rows, resultRowKey);
	return { rows, query };
}
