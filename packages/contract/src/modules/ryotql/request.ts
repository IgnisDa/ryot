import { Schema } from "effect";

import type { Entitlement } from "../../schema/entitlement";
import { JsonValue } from "../../schema/json";
import { strictStruct } from "../../schema/utils";
import { Filter, filterEntitlement, FilterField } from "../filters/schemas";
import { BrowseSort } from "../filters/sort";
import { PageDraftBuildIdentity } from "../pages/identity";
import { PluginPackageReference, SavedViewReference } from "../plugins/references";
import { PluginDraftIdentity } from "../plugins/workspaces";
import { PluginRyotQLDocument, RyotQLDocument, stampRyotQLDocument } from "./authored";
import { argumentEntitlements, ParameterSchema } from "./parameters";

const PagePreviewQuerySource = strictStruct({
	...PageDraftBuildIdentity.fields,
	query: Schema.NonEmptyString,
	kind: Schema.Literal("page-preview"),
});
type PagePreviewQuerySource = typeof PagePreviewQuerySource.Type;

const executionSources = <Document extends Schema.Top>(document: Document) => {
	const inline = strictStruct({
		document,
		kind: Schema.Literal("inline"),
		query: Schema.optional(Schema.NonEmptyString),
	});
	const plugin = strictStruct({
		kind: Schema.Literal("plugin"),
		...PluginPackageReference.fields,
		query: Schema.NonEmptyString,
	});
	return {
		inline,
		plugin,
		members: [
			PagePreviewQuerySource,
			inline,
			strictStruct({
				query: Schema.NonEmptyString,
				reference: SavedViewReference,
				kind: Schema.Literal("savedView"),
			}),
			plugin,
			strictStruct({
				kind: Schema.Literal("page"),
				query: Schema.NonEmptyString,
				pageId: Schema.NonEmptyString,
			}),
		] as const,
	};
};

const kernelSources = executionSources(RyotQLDocument);

/** A source the kernel resolves, including the `plugin-draft` source only its draft preview host sends. */
export const ExecutionSource = Schema.Union([
	...kernelSources.members,
	strictStruct({
		...PluginDraftIdentity.fields,
		kind: Schema.Literal("plugin-draft"),
		source: Schema.Union([kernelSources.inline, kernelSources.plugin]),
	}),
]);
export type ExecutionSource = typeof ExecutionSource.Type;

/** A source sent from plugin or kernel code, whose inline document the receiving side stamps. */
export const PluginExecutionSource = Schema.Union(executionSources(PluginRyotQLDocument).members);
export type PluginExecutionSource = typeof PluginExecutionSource.Type;

export const stampExecutionSource = (
	namespace: string,
	source: PluginExecutionSource,
): ExecutionSource =>
	source.kind === "inline"
		? { ...source, document: stampRyotQLDocument(namespace, source.document) }
		: source;

export const QueryPage = strictStruct({
	after: Schema.optional(Schema.NonEmptyString),
	limit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
});
export const RequestValues = {
	filter: Schema.optional(Filter),
	sort: Schema.optional(Schema.NonEmptyString),
	pages: Schema.optional(Schema.Record(Schema.String, QueryPage)),
	arguments: Schema.optional(Schema.Record(Schema.String, JsonValue)),
};
export const ExecutionRequest = strictStruct({ source: ExecutionSource, ...RequestValues });
export const executionEntitlements = (
	parameters: Parameters<typeof argumentEntitlements>[0],
	request: { readonly arguments?: unknown; readonly filter?: Filter | undefined },
	declared: undefined | Entitlement,
) =>
	[
		declared,
		filterEntitlement(request.filter),
		...argumentEntitlements(parameters, request.arguments),
	].filter((entitlement) => entitlement !== undefined);
export type ExecutionRequest = typeof ExecutionRequest.Type;
export const PluginExecutionRequest = strictStruct({
	source: PluginExecutionSource,
	...RequestValues,
});
export type PluginExecutionRequest = typeof PluginExecutionRequest.Type;
export const VisitorRequest = strictStruct({ query: Schema.NonEmptyString, ...RequestValues });
export type VisitorRequest = typeof VisitorRequest.Type;
export const VisitorDescribeRequest = strictStruct({
	query: Schema.NonEmptyString,
	arguments: RequestValues.arguments,
});
export type VisitorDescribeRequest = typeof VisitorDescribeRequest.Type;
export const DescribeRequest = strictStruct({
	source: ExecutionSource,
	arguments: RequestValues.arguments,
});
export const PluginDescribeRequest = strictStruct({
	source: PluginExecutionSource,
	arguments: RequestValues.arguments,
});

export const DescribeResponse = strictStruct({
	parameters: ParameterSchema,
	filter: Schema.Array(FilterField),
	sort: Schema.Array(strictStruct({ key: Schema.NonEmptyString, ...BrowseSort.fields })),
});
