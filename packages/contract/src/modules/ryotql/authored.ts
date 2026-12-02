import { isObjectRecord, isUnknownArray } from "@ryot-app/ts-utils/predicates";
import { Result, Schema } from "effect";

import type { PluginId } from "../../schema/brands";
import { strictStruct } from "../../schema/utils";
import { ValueFilterField } from "../filters/schemas";
import { BrowseSort } from "../filters/sort";
import { stampAppSchema } from "../plugins/manifest-text";
import { PluginIdentityReference, QueryOwnerReference } from "../plugins/references";
import { DateBucketUnit } from "./grammar";
import type { WildcardSelection } from "./language";
import { AggregateOrderBy, languageCodecs } from "./language";
import * as Bound from "./language";
import { ParameterSchema, PluginParameterSchema } from "./parameters";

export const ParameterExpression = strictStruct({
	name: Schema.NonEmptyString,
	type: Schema.Literal("parameter"),
});
export type ParameterExpression = typeof ParameterExpression.Type;
const ReportingTimeZone = strictStruct({
	type: Schema.Literal("context"),
	name: Schema.Literal("reportingTimeZone"),
});
type ReportingTimeZone = typeof ReportingTimeZone.Type;
const TimeZoneInput = Schema.Union([Schema.String, ParameterExpression, ReportingTimeZone]);
export type Ordering =
	| { readonly type: "sort"; readonly otherwise: readonly OrderBy[] }
	| {
			readonly type: "choice";
			readonly parameter: string;
			readonly cases: Readonly<Record<string, Ordering | readonly OrderBy[]>>;
	  };
export const Ordering: Schema.Codec<Ordering, unknown> = Schema.suspend(() =>
	Schema.Union([
		strictStruct({ type: Schema.Literal("sort"), otherwise: Schema.Array(OrderBy) }),
		strictStruct({
			parameter: Schema.String,
			type: Schema.Literal("choice"),
			cases: Schema.Record(Schema.String, Schema.Union([Schema.Array(OrderBy), Ordering])),
		}),
	]),
);
export type AggregateOrdering =
	| { readonly type: "sort"; readonly otherwise: readonly Bound.AggregateOrderBy[] }
	| {
			readonly type: "choice";
			readonly parameter: string;
			readonly cases: Readonly<
				Record<string, AggregateOrdering | readonly Bound.AggregateOrderBy[]>
			>;
	  };
export const AggregateOrdering: Schema.Codec<AggregateOrdering, unknown> = Schema.suspend(() =>
	Schema.Union([
		strictStruct({ type: Schema.Literal("sort"), otherwise: Schema.Array(Bound.AggregateOrderBy) }),
		strictStruct({
			parameter: Schema.String,
			type: Schema.Literal("choice"),
			cases: Schema.Record(
				Schema.String,
				Schema.Union([Schema.Array(Bound.AggregateOrderBy), AggregateOrdering]),
			),
		}),
	]),
);
export const OutputControlField = Schema.Union([
	strictStruct({ ...ValueFilterField.members[0].fields, sort: Schema.optionalKey(BrowseSort) }),
	strictStruct({ ...ValueFilterField.members[1].fields, sort: Schema.optionalKey(BrowseSort) }),
]);
export type OutputControlField = typeof OutputControlField.Type;

const AtomicControlTarget = Schema.Union([
	strictStruct({
		alias: Schema.String,
		kind: Schema.Literal("browse"),
		schemas: Schema.NonEmptyArray(
			strictStruct({ owner: QueryOwnerReference, slug: Schema.NonEmptyString }),
		),
	}),
	strictStruct({
		kind: Schema.Literal("outputs"),
		fields: Schema.Array(OutputControlField),
		query: Schema.optional(Schema.NonEmptyString),
	}),
]);
export const ControlTarget = Schema.Union([
	AtomicControlTarget,
	strictStruct({
		kind: Schema.Literal("composite"),
		targets: Schema.NonEmptyArray(AtomicControlTarget),
	}),
]);
export const controlTargets = (
	target: typeof ControlTarget.Type,
): readonly (typeof AtomicControlTarget.Type)[] =>
	target.kind === "composite" ? target.targets : [target];

export const Controls = strictStruct({
	sort: Schema.optional(ControlTarget),
	filter: Schema.optional(ControlTarget),
});
export type Controls = typeof Controls.Type;

export const TableReference = Schema.Union([
	Bound.TableReference,
	strictStruct({
		alias: Schema.String,
		parameter: Schema.NonEmptyString,
		type: Schema.Literal("sourceEntity"),
	}),
]);
export type Join = Bound.JoinOf<AuthoredDialect>;

export type OrderBy = Bound.OrderByOf<AuthoredDialect>;

export type Include = Bound.IncludeOf<AuthoredDialect>;
export type TableReference = typeof TableReference.Type;
export type Predicate = Bound.PredicateOf<AuthoredDialect>;
export type RowSelection = FieldSelection | WildcardSelection;
export type FieldSelection = Bound.FieldSelectionOf<AuthoredDialect>;
export type AggregationSpec = Bound.AggregationSpecOf<AuthoredDialect>;
export type ExistsExpression = Bound.ExistsExpressionOf<AuthoredDialect>;
export type ScalarExpression = Bound.ScalarExpressionOf<AuthoredDialect>;
export type CorrelatedQuerySet = Bound.CorrelatedQuerySetOf<AuthoredDialect>;
export type JsonElementsJoin = Extract<Join, { readonly type: "jsonElements" }>;
export type JsonArrayCountExpression = Bound.JsonArrayCountExpressionOf<AuthoredDialect>;
export type JsonArrayFirstExpression = Bound.JsonArrayFirstExpressionOf<AuthoredDialect>;
export type JsonArrayExistsExpression = Bound.JsonArrayExistsExpressionOf<AuthoredDialect>;
export type AggregateMeasure = { readonly key: string; readonly aggregation: AggregationSpec };
export interface AuthoredDialect {
	readonly table: TableReference;
	readonly amount: number | ParameterExpression;
	readonly ordering: Ordering | readonly [OrderBy, ...OrderBy[]];
	readonly bucket: ParameterExpression | typeof DateBucketUnit.Type;
	readonly timeZone: string | ReportingTimeZone | ParameterExpression;
	readonly inValues: ParameterExpression | readonly ScalarExpression[];
	readonly expression:
		| ParameterExpression
		| { readonly type: "now" }
		| {
				readonly type: "choice";
				readonly parameter: string;
				readonly cases: Readonly<Record<string, ScalarExpression>>;
		  };
	readonly predicate:
		| { readonly type: "filter" }
		| { readonly type: "whenSet"; readonly parameter: string; readonly predicate: Predicate }
		| {
				readonly type: "choice";
				readonly parameter: string;
				readonly cases: Readonly<Record<string, Predicate>>;
		  };
}

const codecs = languageCodecs({
	table: TableReference,
	timeZone: TimeZoneInput,
	identifier: (name) => `AuthoredRyotQL${name}`,
	amount: Schema.Union([Schema.Finite, ParameterExpression]),
	bucket: Schema.Union([DateBucketUnit, ParameterExpression]),
	include: Schema.suspend((): Schema.Codec<Include, unknown> => Include),
	predicate: Schema.suspend((): Schema.Codec<Predicate, unknown> => Predicate),
	ordering: (orderBy) => Schema.Union([Schema.NonEmptyArray(orderBy), Ordering]),
	exists: Schema.suspend((): Schema.Codec<ExistsExpression, unknown> => ExistsExpression),
	query: Schema.suspend((): Schema.Codec<CorrelatedQuerySet, unknown> => CorrelatedQuerySet),
	aggregation: Schema.suspend((): Schema.Codec<AggregationSpec, unknown> => AggregationSpec),
	expression: Schema.suspend((): Schema.Codec<ScalarExpression, unknown> => ScalarExpression),
	jsonFirst: Schema.suspend(
		(): Schema.Codec<JsonArrayFirstExpression, unknown> => JsonArrayFirstExpression,
	),
	jsonCount: Schema.suspend(
		(): Schema.Codec<JsonArrayCountExpression, unknown> => JsonArrayCountExpression,
	),
	jsonExists: Schema.suspend(
		(): Schema.Codec<JsonArrayExistsExpression, unknown> => JsonArrayExistsExpression,
	),
	inValues: Schema.Union([
		Schema.Array(Schema.suspend((): Schema.Codec<ScalarExpression, unknown> => ScalarExpression)),
		ParameterExpression,
	]),
});

export const { Join, OrderBy, RowSelection, FieldSelection, JsonElementsJoin, AggregateMeasure } =
	codecs;

export const CorrelatedQuerySet: Schema.Codec<CorrelatedQuerySet, unknown> = codecs.query.annotate({
	identifier: "AuthoredRyotQLCorrelatedQuerySet",
});

export const AggregationSpec: Schema.Codec<AggregationSpec, unknown> = codecs.aggregation.annotate({
	identifier: "AuthoredRyotQLAggregationSpec",
});

export const ExistsExpression: Schema.Codec<ExistsExpression, unknown> = codecs.exists.annotate({
	identifier: "AuthoredRyotQLExistsExpression",
});

export const JsonArrayExistsExpression: Schema.Codec<JsonArrayExistsExpression, unknown> =
	codecs.jsonExists.annotate({ identifier: "AuthoredRyotQLJsonArrayExistsExpression" });

export const JsonArrayFirstExpression: Schema.Codec<JsonArrayFirstExpression, unknown> =
	codecs.jsonFirst.annotate({ identifier: "AuthoredRyotQLJsonArrayFirstExpression" });

export const JsonArrayCountExpression: Schema.Codec<JsonArrayCountExpression, unknown> =
	codecs.jsonCount.annotate({ identifier: "AuthoredRyotQLJsonArrayCountExpression" });

export const Include: Schema.Codec<Include, unknown> = codecs.include.annotate({
	identifier: "AuthoredRyotQLInclude",
});

export const ScalarExpression: Schema.Codec<ScalarExpression, unknown> = Schema.Union([
	ParameterExpression,
	strictStruct({ type: Schema.Literal("now") }),
	strictStruct({
		parameter: Schema.String,
		type: Schema.Literal("choice"),
		cases: Schema.Record(
			Schema.String,
			Schema.suspend((): Schema.Codec<ScalarExpression, unknown> => ScalarExpression),
		),
	}),
	...codecs.expressions,
]).annotate({ identifier: "AuthoredRyotQLScalarExpression" });

export const Predicate: Schema.Codec<Predicate, unknown> = Schema.Union([
	strictStruct({ type: Schema.Literal("filter") }),
	strictStruct({
		parameter: Schema.String,
		type: Schema.Literal("whenSet"),
		predicate: Schema.suspend((): Schema.Codec<Predicate, unknown> => Predicate),
	}),
	strictStruct({
		parameter: Schema.String,
		type: Schema.Literal("choice"),
		cases: Schema.Record(
			Schema.String,
			Schema.suspend((): Schema.Codec<Predicate, unknown> => Predicate),
		),
	}),
	...codecs.predicates,
]).annotate({ identifier: "AuthoredRyotQLPredicate" });

export const Pagination = strictStruct({
	limit: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
	maxLimit: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
}).annotate({ identifier: "AuthoredRyotQLPagination" });
export type Pagination = typeof Pagination.Type;

export const RowsOutput = strictStruct({
	pagination: Pagination,
	type: Schema.Literal("rows"),
	fields: Schema.Array(RowSelection),
	include: Schema.optional(Schema.NonEmptyArray(Include)),
	orderBy: Schema.Union([Schema.Array(OrderBy), Ordering]),
	presentation: Schema.optional(Bound.PresentationSelection),
}).annotate({ identifier: "AuthoredRyotQLRowsOutput" });
export type RowsOutput = typeof RowsOutput.Type;

export const AggregateOutput = strictStruct({
	type: Schema.Literal("aggregate"),
	measures: Schema.NonEmptyArray(AggregateMeasure),
	groupBy: Schema.optional(Schema.Array(FieldSelection)),
	limit: Schema.optional(Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)))),
	maxLimit: Schema.optional(Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)))),
	orderBy: Schema.optional(
		Schema.Union([Schema.NonEmptyArray(AggregateOrderBy), AggregateOrdering]),
	),
}).annotate({ identifier: "AuthoredRyotQLAggregateOutput" });
export type AggregateOutput = typeof AggregateOutput.Type;

export const NamedQuery = strictStruct({
	from: TableReference,
	where: Schema.optional(Predicate),
	joins: Schema.optional(Schema.NonEmptyArray(Join)),
	output: Schema.Union([RowsOutput, AggregateOutput]),
}).annotate({ identifier: "AuthoredRyotQLNamedQuery" });
export type NamedQuery = typeof NamedQuery.Type;

const ryotQLDocument = <Parameters extends Schema.Top>(parameters: Parameters) =>
	strictStruct({
		controls: Schema.optional(Controls),
		parameters: Schema.optional(parameters),
		queries: Schema.Record(Schema.String, NamedQuery),
	});

export const RyotQLDocument = ryotQLDocument(ParameterSchema).annotate({
	identifier: "AuthoredRyotQLDocument",
});
export type RyotQLDocument = typeof RyotQLDocument.Type;

/**
 * A document authored in plugin or kernel code, such as manifest queries and recipes: parameter
 * text is manifest text or a kernel message, stamped with the authoring namespace where it enters.
 */
export const PluginRyotQLDocument = ryotQLDocument(PluginParameterSchema).annotate({
	identifier: "PluginRyotQLDocument",
});
export type PluginRyotQLDocument = typeof PluginRyotQLDocument.Type;

export const stampRyotQLDocument = (
	namespace: string,
	document: PluginRyotQLDocument,
): RyotQLDocument => {
	const { parameters, ...rest } = document;
	return parameters === undefined
		? rest
		: { ...rest, parameters: stampAppSchema(namespace, parameters) };
};

type AuthoredMapping = {
	readonly clock?: () => void;
	readonly sourceEntity?: () => void;
	readonly alias?: (alias: string) => string;
	readonly table?: (table: string) => string;
	readonly node?: (node: Readonly<Record<string, unknown>>) => void;
	readonly reference?: (reference: PluginIdentityReference) => PluginIdentityReference;
};

const mapAuthoredNode = (value: unknown, transform: AuthoredMapping): unknown => {
	if (isUnknownArray(value)) {
		return value.map((child) => mapAuthoredNode(child, transform));
	}
	if (!isObjectRecord(value) || value["type"] === "literal") {
		return value;
	}
	const reference = Schema.decodeUnknownResult(PluginIdentityReference)(value);
	if (Result.isSuccess(reference)) {
		return transform.reference?.(reference.success) ?? reference.success;
	}
	transform.node?.(value);
	if (value["type"] === "sourceEntity") {
		transform.sourceEntity?.();
	}
	if (value["type"] === "now" || value["type"] === "currentDate") {
		transform.clock?.();
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, child]) => {
			if (typeof child === "string") {
				if (transform.alias !== undefined && (key === "alias" || key === "tableAlias")) {
					return [key, transform.alias(child)];
				}
				if (
					transform.table !== undefined &&
					key === "table" &&
					typeof value["alias"] === "string"
				) {
					return [key, transform.table(child)];
				}
			}
			return [key, mapAuthoredNode(child, transform)];
		}),
	);
};

export const mapPluginIdentityReferences = (
	document: RyotQLDocument,
	transform: (reference: PluginIdentityReference) => PluginIdentityReference,
) =>
	Schema.decodeUnknownResult(RyotQLDocument)(mapAuthoredNode(document, { reference: transform }));

/** Stamps a plugin's document with its namespace and binds its `self` references to the plugin. */
export const resolvePluginDocument = (pluginId: PluginId, document: PluginRyotQLDocument) =>
	mapPluginIdentityReferences(stampRyotQLDocument(pluginId, document), (reference) =>
		reference.kind === "self" ? { pluginId, kind: "local" } : reference,
	);

export const pluginIdentityReferences = (document: RyotQLDocument | PluginRyotQLDocument) => {
	const references: PluginIdentityReference[] = [];
	mapAuthoredNode(document, {
		reference: (reference) => {
			references.push(reference);
			return reference;
		},
	});
	return references;
};

export const mapScalarExpression = (
	expression: ScalarExpression,
	transform: AuthoredMapping,
): ScalarExpression =>
	Result.getOrThrow(
		Schema.decodeUnknownResult(ScalarExpression)(mapAuthoredNode(expression, transform)),
	);

const referencedTables = (
	value: RyotQLDocument | ScalarExpression | PluginRyotQLDocument,
): ReadonlySet<string> => {
	const tables = new Set<string>();
	mapAuthoredNode(value, {
		sourceEntity: () => {
			tables.add("sourceEntity");
		},
		table: (table) => {
			tables.add(table);
			return table;
		},
	});
	return tables;
};

export const scalarExpressionTables = (expression: ScalarExpression): ReadonlySet<string> =>
	referencedTables(expression);
export const documentTables = (
	document: RyotQLDocument | PluginRyotQLDocument,
): ReadonlySet<string> => referencedTables(document);

/** Visits every node of an authored value except literals and plugin identity references. */
export const visitAuthoredNodes = (
	value: unknown,
	visit: (node: Readonly<Record<string, unknown>>) => void,
) => {
	mapAuthoredNode(value, { node: visit });
};

export const documentReadsClock = (document: RyotQLDocument | PluginRyotQLDocument) => {
	let reads = false;
	mapAuthoredNode(document, {
		clock: () => {
			reads = true;
		},
	});
	return reads;
};
