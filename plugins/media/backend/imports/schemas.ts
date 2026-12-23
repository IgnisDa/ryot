import {
	genericImportEventIntentSchema,
	genericImportFailureSchema,
	ingestionArtifactsSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { JsonValue } from "@ryot-io/plugin-kit/schema";

import { MediaCopyDetails } from "../../shared/media-copy";
import { UnresolvedEpisodeRef } from "../../shared/media-history";
import { MediaImportPopulationWorkflowOutput } from "../contracts/workflows";

const ResolvedEntityRef = Schema.Struct({
	externalId: Schema.String,
	sourceLabel: Schema.String,
	providerSlug: Schema.String,
	entitySchemaSlug: Schema.String,
	kind: Schema.Literal("resolved"),
});

const UnresolvedEntityRef = Schema.Struct({
	sourceLabel: Schema.String,
	identifierType: Schema.String,
	identifierValue: Schema.String,
	entitySchemaSlug: Schema.String,
	kind: Schema.Literal("unresolved"),
});

export const ImportEntityRef = Schema.Union([ResolvedEntityRef, UnresolvedEntityRef]);

export type ImportEntityRef = typeof ImportEntityRef.Type;

export const NetflixResolutionInput = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({ index: Schema.Int, title: Schema.String, entitySchemaSlug: Schema.String }),
	),
});
export const NetflixResolutionOutput = Schema.Struct({
	results: Schema.Array(
		Schema.Struct({ index: Schema.Int, entityRef: Schema.NullOr(ResolvedEntityRef) }),
	),
});

const mediaEventFields = {
	occurredAt: Schema.String,
	eventSchemaSlug: Schema.String,
	/** The start of the day the source reports, when it lists each day's watching separately. */
	progressSince: Schema.optional(Schema.String),
	sourceItemIndex: Schema.optional(Schema.Finite),
	operationId: Schema.optional(Schema.NonEmptyString),
	properties: Schema.Record(Schema.String, JsonValue),
	continuousProgress: Schema.optional(Schema.Literal(true)),
	attribution: genericImportEventIntentSchema.fields.attribution,
};

const ImportMediaEvent = Schema.Struct({
	...mediaEventFields,
	unresolvedEpisode: Schema.optional(UnresolvedEpisodeRef),
});

export type ImportMediaEvent = typeof ImportMediaEvent.Type;

export const ImportedMediaCopy = Schema.Struct({
	details: MediaCopyDetails,
	source: Schema.NonEmptyString,
	unresolvedEpisode: Schema.optional(UnresolvedEpisodeRef),
	sourceId: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
});

const MediaImportBatchCopy = Schema.Struct({
	...ImportedMediaCopy.fields,
	operationId: Schema.NonEmptyString,
});

const MediaImportRecordedCopy = Schema.Struct({
	...MediaImportBatchCopy.fields,
	itemIndex: Schema.Finite,
	sourceLabel: Schema.String,
	subjectEntityId: Schema.NonEmptyString,
	subjectEntitySchemaSlug: Schema.NonEmptyString,
});

export type MediaImportRecordedCopy = typeof MediaImportRecordedCopy.Type;

const mediaEntityGroupFields = {
	itemIndex: Schema.Finite,
	entityRef: ImportEntityRef,
	collectionMemberships: Schema.Array(Schema.Struct({ collectionName: Schema.String })),
};

const ImportMediaEntityGroup = Schema.Struct({
	...mediaEntityGroupFields,
	events: Schema.Array(ImportMediaEvent),
	copies: Schema.optional(Schema.Array(ImportedMediaCopy)),
});

export type ImportMediaEntityGroup = typeof ImportMediaEntityGroup.Type;

export const MediaImportBatchEntityGroup = Schema.Struct({
	...mediaEntityGroupFields,
	copies: Schema.optional(Schema.Array(MediaImportBatchCopy)),
	events: Schema.Array(
		Schema.Struct({ ...ImportMediaEvent.fields, operationId: Schema.NonEmptyString }),
	),
});

export type MediaImportBatchEntityGroup = typeof MediaImportBatchEntityGroup.Type;

const MediaImportAdapterFailure = Schema.Struct({
	itemIndex: Schema.Finite,
	sourceLabel: Schema.optional(Schema.String),
	stage: genericImportFailureSchema.fields.stage,
	detail: genericImportFailureSchema.fields.detail,
	sourceIdentifier: Schema.optional(Schema.String),
	recordKind: Schema.optional(Schema.NonEmptyString),
	unit: Schema.optional(genericImportFailureSchema.fields.unit),
	context: Schema.optional(Schema.Record(Schema.String, JsonValue)),
	entitySchemaSlug: genericImportFailureSchema.fields.entitySchemaSlug,
});

export type MediaImportAdapterFailure = typeof MediaImportAdapterFailure.Type;

export const MediaImportFailure = Schema.Struct({
	...MediaImportAdapterFailure.fields,
	operationId: genericImportFailureSchema.fields.operationId,
});

export type MediaImportFailure = typeof MediaImportFailure.Type;

export const MediaIntegrationAdapterResult = Schema.Struct({
	failures: Schema.Array(MediaImportAdapterFailure),
	entityGroups: Schema.Array(ImportMediaEntityGroup),
	sourceFailure: Schema.optional(
		Schema.Literals(["input-transformation-failed", "source-fetch-failed"]),
	),
});

export type MediaIntegrationAdapterResult = typeof MediaIntegrationAdapterResult.Type;

export const MediaImportAdapterBatch = Schema.Struct({
	...MediaIntegrationAdapterResult.fields,
	totalItems: Schema.Finite,
	failures: Schema.Array(MediaImportFailure),
	recordedCopies: Schema.Array(MediaImportRecordedCopy),
	entityGroups: Schema.Array(MediaImportBatchEntityGroup),
});

const MediaImportFinalizedEvent = Schema.Struct({
	...mediaEventFields,
	operationId: Schema.NonEmptyString,
	subjectEntityId: Schema.optional(Schema.NonEmptyString),
	coalescing: genericImportEventIntentSchema.fields.coalescing,
	subjectEntitySchemaSlug: Schema.optional(Schema.NonEmptyString),
});

const MediaImportFinalizedEntityGroup = Schema.Struct({
	...mediaEntityGroupFields,
	events: Schema.Array(MediaImportFinalizedEvent),
	copies: Schema.optional(
		Schema.Array(
			Schema.Struct({
				...MediaImportBatchCopy.fields,
				subjectEntityId: Schema.optional(Schema.NonEmptyString),
				subjectEntitySchemaSlug: Schema.optional(Schema.NonEmptyString),
			}),
		),
	),
});

const MediaImportWriteChunkInput = Schema.Struct({
	failures: Schema.Array(MediaImportFailure),
	recordedCopies: Schema.Array(MediaImportRecordedCopy),
	entityGroups: Schema.Array(MediaImportFinalizedEntityGroup),
	ingestionArtifacts: Schema.optional(ingestionArtifactsSchema),
	populationResults: MediaImportPopulationWorkflowOutput.fields.results,
	integration: Schema.optional(
		Schema.Struct({ importRunId: Schema.String, integrationId: Schema.String }),
	),
});

export type MediaImportWriteChunkInput = typeof MediaImportWriteChunkInput.Type;

export const MediaImportWriteChunkActivityInput = Schema.Struct({
	...MediaImportWriteChunkInput.fields,
});
