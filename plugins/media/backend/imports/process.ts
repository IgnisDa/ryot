import {
	genericImportWorkflowResultSchema,
	importSortedRunSchema,
	ingestionArtifactsSchema,
	LifecycleCommand,
	sortedRunMergeInputFields,
} from "@ryot-io/plugin-backend-sdk/imports";
import { Schema } from "@ryot-io/plugin-kit/effect";

import { MediaSourceInput } from "./collection-schemas";
import {
	MediaImportAdapterBatch,
	MediaImportShortVideos,
	MediaIntegrationAdapterResult,
} from "./schemas";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
/** The day of short videos whose records are still being read, which no batch has counted yet. */
const openDay = Schema.NullOr(MediaImportShortVideos);
export const MediaReadBatchInput = Schema.Struct({
	openDay,
	offset: count,
	itemIndex: count,
	lastPage: Schema.Boolean,
	integration: Schema.Boolean,
	dedupKey: Schema.NullOr(Schema.String),
	ingestionArtifacts: ingestionArtifactsSchema,
});
const readFields = {
	openDay,
	offset: count,
	itemIndex: count,
	done: Schema.Boolean,
	batch: MediaImportAdapterBatch,
	dedupKey: Schema.NullOr(Schema.String),
};
export const MediaReadBatchOutput = Schema.Struct({
	...readFields,
	chunkFiles: Schema.Array(Schema.String),
});
export const MediaReadBatchResult = Schema.Struct({
	...readFields,
	chunkHandles: Schema.Array(Schema.String),
});
export const MediaIntegrationArtifactResult = Schema.Struct({
	chunkHandles: Schema.Array(Schema.String),
	advancedAt: Schema.optional(Schema.String),
	carryFile: Schema.optional(Schema.NullOr(Schema.String)),
	sourceFailure: MediaIntegrationAdapterResult.fields.sourceFailure,
});
export const MediaIntegrationCollectionInput = Schema.Struct({
	page: count,
	ordinal: count,
	runId: Schema.String,
	command: LifecycleCommand,
	sourcePayloadHandle: Schema.String,
	carry: Schema.NullOr(Schema.String),
	integrationScriptSlug: Schema.String,
});
export const MediaIntegrationCollectionOutput = Schema.Struct({
	page: count,
	ordinal: count,
	done: Schema.Boolean,
	carry: Schema.NullOr(Schema.String),
	run: Schema.NullOr(importSortedRunSchema),
	sourceFailure: MediaIntegrationAdapterResult.fields.sourceFailure,
});
export const MediaMergeInput = Schema.Struct(sortedRunMergeInputFields);
export const MediaApplicationInput = Schema.Struct({
	openDay,
	page: count,
	batch: count,
	offset: count,
	ordinal: count,
	itemIndex: count,
	issueLimit: count,
	runId: Schema.String,
	command: LifecycleCommand,
	run: importSortedRunSchema,
	dedupKey: Schema.NullOr(Schema.String),
	integrationScriptSlug: Schema.NullOr(Schema.String),
});
export const MediaApplicationOutput = Schema.Struct({
	openDay,
	page: count,
	batch: count,
	offset: count,
	ordinal: count,
	itemIndex: count,
	done: Schema.Boolean,
	incomplete: Schema.Boolean,
	dedupKey: Schema.NullOr(Schema.String),
	issues: genericImportWorkflowResultSchema.fields.issues,
});
export const MediaCollectionInput = Schema.Struct({
	...MediaSourceInput.fields,
	step: count,
	ordinal: count,
	runId: Schema.String,
	source: Schema.String,
	prefix: Schema.String,
	command: LifecycleCommand,
	carry: Schema.NullOr(Schema.String),
	records: Schema.NullOr(Schema.String),
});
export const MediaCollectionOutput = Schema.Struct({
	step: count,
	offset: count,
	ordinal: count,
	itemIndex: count,
	eventOffset: count,
	done: Schema.Boolean,
	header: Schema.String,
	advancedAt: Schema.String,
	carry: Schema.NullOr(Schema.String),
	run: Schema.NullOr(importSortedRunSchema),
});
