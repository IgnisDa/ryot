import {
	defineExecutableAlternatives,
	defineOperationReference,
	defineWorkflow,
	Effect,
	selectExecutable,
} from "@ryot-app/plugin-backend-sdk/workflow";

import {
	MediaImportResolutionActivityInput,
	MediaImportResolutionActivityResult,
	MediaImportResolutionWorkflowInput,
	MediaImportResolutionWorkflowOutput,
} from "../contracts/workflows";

const reference = <const Slug extends string>(operationSlug: Slug) =>
	defineOperationReference({
		operationSlug,
		input: MediaImportResolutionActivityInput,
		output: MediaImportResolutionActivityResult,
	});
const candidates = defineExecutableAlternatives({
	stage: "record",
	id: "record-resolution",
	references: {
		"media-import-resolve.show.tmdb": reference("media-import-resolve.show.tmdb"),
		"media-import-resolve.movie.tmdb": reference("media-import-resolve.movie.tmdb"),
		"media-import-resolve.book.hardcover": reference("media-import-resolve.book.hardcover"),
		"media-import-resolve.book.openlibrary": reference("media-import-resolve.book.openlibrary"),
		"media-import-resolve.book.google-books": reference("media-import-resolve.book.google-books"),
	},
});

export default defineWorkflow({
	name: "Media import resolution",
	slug: "media-import-resolution",
	input: MediaImportResolutionWorkflowInput,
	output: MediaImportResolutionWorkflowOutput,
	run: (input, step) =>
		Effect.gen(function* () {
			const results: Array<(typeof MediaImportResolutionWorkflowOutput.Type)["results"][number]> =
				[];
			for (const item of input.items) {
				const errors: string[] = [];
				let resolved: null | { externalId: string; providerSlug: string } = null;
				for (const [candidateIndex, candidate] of item.candidates.entries()) {
					const result = yield* step.activity(
						`resolve-${item.index}-${candidateIndex}`,
						selectExecutable(candidates, candidate.operationSlug),
						{ value: item.value, identifierType: item.identifierType },
					);
					if (result.status === "failed") {
						errors.push(`${candidate.providerSlug}: ${result.message}`);
						continue;
					}
					if (result.externalId) {
						resolved = { externalId: result.externalId, providerSlug: candidate.providerSlug };
						break;
					}
				}
				results.push(
					resolved
						? { index: item.index, status: "resolved", ...resolved }
						: { errors, index: item.index, status: "unresolved" },
				);
			}
			return { output: { results } };
		}),
});
