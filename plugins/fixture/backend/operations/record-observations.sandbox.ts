import { readBrowserDelivery } from "@ryot-io/plugin-backend-sdk/browser";
import { sandboxScratchManifestSchema } from "@ryot-io/plugin-backend-sdk/filesystem";
import { genericImportChunkSchema, writeImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { recordObservationsInput } from "../lib/observations";

const encodeChunk = Schema.encodeEffect(Schema.fromJsonString(genericImportChunkSchema));

export default defineOperation({
	slug: "record-observations",
	input: recordObservationsInput,
	output: sandboxScratchManifestSchema,
	name: "Fixture browser observations",
	run: () =>
		Effect.gen(function* () {
			const { observations } = yield* readBrowserDelivery;
			const contents = yield* encodeChunk({
				failures: [],
				items: observations.map((observation, itemIndex) => {
					const address = observation.page.url;
					const recordId = `${observation.id}:${observation.observedAt}`;
					return {
						recordId,
						itemIndex,
						relationships: [],
						sourceLabel: address,
						subjectEntityAlias: "web-page",
						sourceIdentifier: observation.id,
						entities: [
							{
								name: address,
								alias: "web-page",
								properties: { address },
								entitySchemaSlug: "web-page",
								operationId: `${recordId}:web-page`,
								match: { name: address, properties: { address } },
							},
						],
						events: [
							{
								entityAlias: "web-page",
								eventSchemaSlug: "observed",
								occurredAt: observation.observedAt,
								operationId: `${recordId}:observed`,
								properties: {
									interval: observation.id,
									seconds:
										observation.kind === "playback"
											? observation.positionSeconds
											: observation.activeSeconds,
								},
							},
						],
					};
				}),
			});
			return { output: yield* writeImportCapture([{ contents, name: "observations.json" }]) };
		}),
});
