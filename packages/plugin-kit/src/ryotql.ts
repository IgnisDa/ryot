// Only environment-neutral modules may appear here: both plugin compilers resolve this file and the
// backend sandbox loads it as a shared runtime. Re-exporting the @ryot-app/ryotql-recipes barrel would
// drag the contract runtime into that runtime, so each recipe module is named on its own.
export * from "@ryot-app/ryotql";
export { IsoDateString } from "@ryot-app/ryotql-recipes/codecs";
export { withinPeriod } from "@ryot-app/ryotql-recipes/periods";
export { rollupSource } from "@ryot-app/ryotql-recipes/rollups";
export { librarySearchQuery } from "@ryot-app/ryotql-recipes/library-search";
export { entityIdentitySelection } from "@ryot-app/ryotql-recipes/entity-identity";
export { entityEventScopeRevisionRecipe } from "@ryot-app/ryotql-recipes/event-scope";
export {
	now,
	sort,
	filter,
	dateAdd,
	parameters,
	aggregateSort,
	reportingTimeZone,
} from "@ryot-app/ryotql/authoring";
export type {
	DescribeResponse,
	PluginExecutionSource,
	PluginExecutionRequest,
} from "@ryot-app/contract/modules/ryotql/request";
export {
	eventReadRecipe,
	entityReadRecipe,
	type EventReadResult,
	type EntityReadResult,
} from "@ryot-app/ryotql-recipes/scripts";
export {
	eventIsAfter,
	latestEventField,
	eventOrderAscending,
	eventOrderDescending,
} from "@ryot-app/ryotql-recipes/event-expressions";

export {
	property,
	propertyDate,
	propertyJson,
	propertyText,
	propertyNumber,
	propertyBoolean,
} from "@ryot-app/ryotql-recipes/properties";
export {
	foldSubjectRows,
	type FoldDeclarations,
	foldEventImageSelection,
	foldSubjectEventPredicate,
	foldEventSubjectSelection,
} from "@ryot-app/ryotql-recipes/fold-events";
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
} from "@ryot-app/contract/modules/ryotql/authored";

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
} from "@ryot-app/ryotql-recipes/projection-status";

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
} from "@ryot-app/ryotql-recipes/reporting-parameters";
