import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { PluginExecutionRequest } from "@ryot-io/plugin-kit/ryotql";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";

const rowsResponse = (entityIds: string[]) => ({
	data: {
		episodes: {
			type: "rows" as const,
			items: entityIds.map((entityId) => ({ entityId })),
			pageInfo: { limit: 2, hasMore: false, nextCursor: null },
		},
	},
});

export const recordingEpisodeQueries = (responses: string[][]) => {
	const documents: RyotQLDocument[] = [];
	return {
		documents,
		executeRyotql: (document: PluginExecutionRequest) =>
			Effect.sync(() => {
				documents.push(bindTestRequest(document));
				return rowsResponse(responses[documents.length - 1] ?? []);
			}),
	};
};
