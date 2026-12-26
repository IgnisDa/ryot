import { sandboxScratchManifestSchema } from "@ryot-io/plugin-backend-sdk/filesystem";
import {
	genericImportChunkSchema,
	readImportCapture,
	writeImportCapture,
} from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { createMediaImportChunk } from "./chunks";
import { copySourceKey } from "./copy-keys";
import { admitIntegrationProgress } from "./integration-progress";
import { unrecordedShortVideos } from "./recorded-short-videos";
import { MediaImportAdapterBatch, MediaImportWriteChunkActivityInput } from "./schemas";

export default defineOperation({
	slug: "import.write-chunks",
	name: "Write media import chunks",
	output: sandboxScratchManifestSchema,
	input: MediaImportWriteChunkActivityInput,
	run: (input, host) =>
		Effect.gen(function* () {
			const original = input.ingestionArtifacts
				? yield* Schema.decodeEffect(Schema.fromJsonString(MediaImportAdapterBatch))(
						new TextDecoder().decode(yield* readImportCapture("batch")),
					)
				: null;
			const events = new Map(
				original?.entityGroups.flatMap((group) =>
					group.events.map((event) => [event.operationId, event] as const),
				),
			);
			const groups = new Map(original?.entityGroups.map((group) => [group.itemIndex, group]));
			const copies = new Map(original?.recordedCopies.map((copy) => [copy.operationId, copy]));
			const restored = {
				...input,
				failures: [...(original?.failures ?? []), ...input.failures],
				shortVideos: yield* unrecordedShortVideos(input.shortVideos, host),
				recordedCopies: input.recordedCopies.map((copy) => ({
					...copy,
					sourceLabel: copies.get(copy.operationId)?.sourceLabel ?? copy.sourceLabel,
				})),
				entityGroups: input.entityGroups.map((group) => ({
					...group,
					collectionMemberships:
						groups.get(group.itemIndex)?.collectionMemberships ?? group.collectionMemberships,
					entityRef: {
						...group.entityRef,
						sourceLabel:
							groups.get(group.itemIndex)?.entityRef.sourceLabel ?? group.entityRef.sourceLabel,
					},
					events: group.events.map((event) => ({
						...event,
						properties: events.get(event.operationId)?.properties ?? event.properties,
						attribution: events.get(event.operationId)?.attribution ?? event.attribution,
					})),
				})),
			};
			const admitted = yield* admitIntegrationProgress(restored, host);
			const integrationSourceKey =
				admitted.recordedCopies.length ||
				admitted.entityGroups.some((group) => group.copies?.length)
					? yield* copySourceKey(host, admitted.integration !== undefined)
					: undefined;
			const chunk = createMediaImportChunk(admitted, integrationSourceKey);
			const contents = yield* Schema.encodeEffect(Schema.fromJsonString(genericImportChunkSchema))(
				chunk,
			);
			return yield* writeImportCapture([{ contents, name: "writes.json" }]);
		}).pipe(Effect.map((output) => ({ output }))),
});
