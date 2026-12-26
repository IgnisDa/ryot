// Only environment-neutral modules may appear here: both plugin compilers resolve this file and the
// backend sandbox loads it as a shared runtime. Re-exporting the @ryot-io/ryotql-recipes barrel would
// drag the contract runtime into that runtime, so each recipe module is named on its own.
export * from "@ryot-io/ryotql";
export { withinPeriod } from "@ryot-io/ryotql-recipes/periods";
export { rollupSource } from "@ryot-io/ryotql-recipes/rollups";
export { RowOwnership, IsoDateString } from "@ryot-io/ryotql-recipes/codecs";
export { librarySearchQueries } from "@ryot-io/ryotql-recipes/library-search";
export { entityIdentitySelection } from "@ryot-io/ryotql-recipes/entity-identity";
export { entityEventScopeRevisionRecipe } from "@ryot-io/ryotql-recipes/event-scope";
export { collectionMembershipPredicate } from "@ryot-io/ryotql-recipes/collection-membership";
export {
	readAllPages,
	MAX_PAGE_ROWS,
	nextPageCursor,
	PaginationError,
} from "@ryot-io/ryotql/paging";
export {
	now,
	sort,
	filter,
	dateAdd,
	parameters,
	aggregateSort,
	reportingTimeZone,
} from "@ryot-io/ryotql/authoring";
export type {
	DescribeResponse,
	PluginExecutionSource,
	PluginExecutionRequest,
} from "@ryot-io/contract/modules/ryotql/request";
export {
	eventReadRecipe,
	entityReadRecipe,
	type EventReadResult,
	type EntityReadResult,
} from "@ryot-io/ryotql-recipes/scripts";
export {
	eventIsAfter,
	latestEventField,
	eventOrderAscending,
	eventOrderDescending,
} from "@ryot-io/ryotql-recipes/event-expressions";

export {
	property,
	propertyDate,
	propertyJson,
	propertyText,
	propertyNumber,
	propertyBoolean,
} from "@ryot-io/ryotql-recipes/properties";
export {
	foldSubjectRows,
	type FoldDeclarations,
	foldEventImageSelection,
	foldSubjectEventPredicate,
	foldEventSubjectSelection,
} from "@ryot-io/ryotql-recipes/fold-events";
export type {
	Join,
	OrderBy,
	Include,
	Controls,
	Predicate,
	NamedQuery,
	RowsOutput,
	TableReference,
	FieldSelection,
	ScalarExpression,
	AggregateOrdering,
	ParameterExpression,
	PluginRyotQLDocument,
} from "@ryot-io/contract/modules/ryotql/authored";

export {
	foldedEvent,
	foldedEvents,
	eventProcessing,
	type FoldRouting,
	type FoldCoverage,
	foldStatusMeasures,
	ProjectionProcessing,
	foldBacklogPredicate,
	projectionProcessing,
	projectionProcessingState,
	projectionProcessingMeasures,
} from "@ryot-io/ryotql-recipes/projection-status";

export {
	reportingWindow,
	reportingArguments,
	reportingParameters,
	type ReportingWindow,
	expressionDateWindow,
	reportingDatePredicate,
	reportingSincePredicate,
	reportingParameterFields,
	reportingPeriodPredicate,
	expressionPeriodPredicate,
	reportingGroupingExpression,
} from "@ryot-io/ryotql-recipes/reporting-parameters";
