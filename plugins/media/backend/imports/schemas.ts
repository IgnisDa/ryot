import {
	genericImportEventIntentSchema,
	genericImportFailureSchema,
	ingestionArtifactsSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { CalendarDate, JsonValue } from "@ryot-io/plugin-kit/schema";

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

export const TitleResolutionInput = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({
			index: Schema.Int,
			identifier: Schema.String,
			entitySchemaSlug: Schema.String,
		}),
	),
});
export const TitleResolutionOutput = Schema.Struct({
	results: Schema.Array(
		Schema.Struct({
			index: Schema.Int,
			entityRef: Schema.NullOr(ResolvedEntityRef),
			/** Set when the person chose not to import this kind of title. */
			leftOut: Schema.optional(Schema.Literal(true)),
		}),
	),
});

const openFor = Schema.NullOr(Schema.Finite);
export const UnfinishedPlaysInput = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({ seconds: openFor, externalId: Schema.String, operationId: Schema.String }),
	),
});
export const UnfinishedPlaysOutput = Schema.Struct({ unfinished: Schema.Array(Schema.String) });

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
	/**
	 * The seconds until the next title was opened, for a source that lists only openings; null when
	 * nothing followed. The play is left out when the title is longer.
	 */
	openFor: Schema.optional(openFor),
	unresolvedEpisode: Schema.optional(UnresolvedEpisodeRef),
	/** Leaves the play out when the title was already played in this span, such as that day. */
	unlessPlayedIn: Schema.optional(
		Schema.Struct({ endsAt: Schema.Finite, startsAt: Schema.Finite }),
	),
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

export const ShortVideoLookupInput = Schema.Struct({ externalIds: Schema.Array(Schema.String) });
export const ShortVideoLookupOutput = Schema.Struct({ shortVideos: Schema.Array(Schema.String) });

/** How many short videos a source lists for one app on one day. */
export const ImportedShortVideos = Schema.Struct({
	occurredAt: Schema.String,
	app: Schema.NonEmptyString,
	calendarDate: CalendarDate,
	count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	/** Videos of that day to look up, when the source does not say which were short ones. */
	unsorted: Schema.optional(
		Schema.Struct({ providerSlug: Schema.String, externalIds: Schema.Array(Schema.String) }),
	),
});

export type ImportedShortVideos = typeof ImportedShortVideos.Type;

const mediaEntityGroupFields = {
	itemIndex: Schema.Finite,
	entityRef: ImportEntityRef,
	/** Also follows the title, for news about it. */
	monitored: Schema.optional(Schema.Literal(true)),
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
	shortVideos: Schema.optional(Schema.Array(ImportedShortVideos)),
	sourceFailure: Schema.optional(
		Schema.Literals(["input-transformation-failed", "source-fetch-failed"]),
	),
});

export type MediaIntegrationAdapterResult = typeof MediaIntegrationAdapterResult.Type;

export const MediaImportShortVideos = Schema.Struct({
	...ImportedShortVideos.fields,
	itemIndex: Schema.Finite,
});

export type MediaImportShortVideos = typeof MediaImportShortVideos.Type;

export const MediaImportAdapterBatch = Schema.Struct({
	...MediaIntegrationAdapterResult.fields,
	totalItems: Schema.Finite,
	failures: Schema.Array(MediaImportFailure),
	shortVideos: Schema.Array(MediaImportShortVideos),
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
	shortVideos: Schema.Array(MediaImportShortVideos),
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
