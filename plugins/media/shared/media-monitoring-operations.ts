import { Schema } from "@ryot-io/plugin-kit/effect";
import { defineQueryContract, parameters } from "@ryot-io/plugin-kit/ryotql";

import { catalogMessage } from "./messages.generated";

const MediaMonitoringInputFields = {
	entityIds: Schema.Array(Schema.String).pipe(
		Schema.check(Schema.isMinLength(1)),
		Schema.check(Schema.isMaxLength(50)),
	),
};

const MediaMonitoringFoundResult = Schema.Struct({
	entityId: Schema.String,
	status: Schema.Literal("found"),
	isMediaMonitored: Schema.Boolean,
});

const MediaMonitoringNotFoundResult = Schema.Struct({
	entityId: Schema.String,
	status: Schema.Literal("notFound"),
});

const MediaMonitoringResult = Schema.Union([
	MediaMonitoringFoundResult,
	MediaMonitoringNotFoundResult,
]);

export type MediaMonitoringResult = Schema.Schema.Type<typeof MediaMonitoringResult>;

export const MediaMonitoringEnableInput = Schema.Struct(MediaMonitoringInputFields);
export const MediaMonitoringDisableInput = Schema.Struct(MediaMonitoringInputFields);

export const MediaMonitoringOutput = Schema.Struct({
	results: Schema.Array(MediaMonitoringResult),
});

type MediaMonitoringOutput = Schema.Schema.Type<typeof MediaMonitoringOutput>;

export const mediaMonitoringParameters = parameters({
	fields: {
		entityIds: {
			type: "array",
			label: catalogMessage("query-parameter.titles"),
			validation: { minItems: 1, maxItems: 50, required: true },
			description: "Media entities whose monitoring state to read",
			items: {
				type: "string",
				validation: { required: true },
				description: "Media entity ID",
				label: catalogMessage("query-parameter.title"),
			},
		},
	},
});

export const mediaMonitoringStatusQuery = defineQueryContract({
	result: { items: MediaMonitoringResult },
	parameters: mediaMonitoringParameters.schema,
});
