// Only environment-neutral modules may appear here: both plugin compilers resolve this file, and the
// client bundler serves "effect" from a narrow shim, so everything reachable from here is limited to
// the namespaces that shim provides. Re-exporting the @ryot-app/ryotql-recipes barrel would also drag
// the contract runtime into every plugin artifact, which is why the event helpers sit in their own
// module rather than being pulled from the barrel.
export * from "@ryot-app/ryotql";
export { JsonValue } from "@ryot-app/contract/schema/json";
export { IsoDateString } from "@ryot-app/ryotql-recipes/codecs";
export { withinPeriod } from "@ryot-app/ryotql-recipes/periods";
export { rollupSource } from "@ryot-app/ryotql-recipes/rollups";
export { librarySearchQuery } from "@ryot-app/ryotql-recipes/library-search";
export { entityIdentitySelection } from "@ryot-app/ryotql-recipes/entity-identity";
export {
	now,
	sort,
	filter,
	dateAdd,
	parameters,
	aggregateSort,
	reportingTimeZone,
} from "@ryot-app/ryotql/authoring";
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
