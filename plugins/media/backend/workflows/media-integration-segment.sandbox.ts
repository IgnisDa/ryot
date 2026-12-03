import { defineWorkflow, Effect, selectExecutable } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";

import { applyMediaSegment } from "../imports/application-segment";
import {
	MediaApplicationInput,
	MediaApplicationOutput,
	MediaIntegrationCollectionInput,
	MediaIntegrationCollectionOutput,
} from "../imports/process";
import { mediaIntegrations } from "../imports/references";
import { collectMediaIntegrationWindows } from "../integrations/collection";

const contextSchema = Schema.Record(Schema.String, Schema.Unknown);
export default defineWorkflow({
	slug: "media-integration-segment",
	name: "Collect and apply bounded media integration windows",
	input: Schema.Union([MediaApplicationInput, MediaIntegrationCollectionInput]),
	output: Schema.Union([MediaApplicationOutput, MediaIntegrationCollectionOutput]),
	run: (input, step) =>
		"carry" in input
			? Effect.gen(function* () {
					return { output: yield* collectMediaIntegrationWindows(input, step) };
				})
			: Effect.gen(function* () {
					if (!input.integrationScriptSlug) {
						throw new Error("Media integration application is missing its admitted adapter");
					}
					const adapter = selectExecutable(mediaIntegrations, input.integrationScriptSlug);
					const context = yield* Schema.decodeUnknownEffect(contextSchema)(
						input.integrationContext,
					);
					return {
						output: yield* applyMediaSegment(input, step, function* (ingestionConfirmation, batch) {
							return yield* step.activity(
								`confirm:${batch}:${ingestionConfirmation.part}`,
								adapter,
								{ ...context, ingestionConfirmation },
							);
						}),
					};
				}),
});
