import { Schema } from "effect";

import type { Entitlement } from "../../schema/entitlement";
import { JsonValue } from "../../schema/json";
import { strictStruct } from "../../schema/utils";
import { Filter, filterEntitlement, FilterField } from "../filters/schemas";
import { BrowseSort, BrowseSortValueType } from "../filters/sort";
import { PluginDraftIdentity } from "../plugins/drafts";
import { PluginPackageReference, SavedViewReference } from "../plugins/references";
import { PluginRyotQLDocument, RyotQLDocument, stampRyotQLDocument } from "./authored";
import { argumentEntitlements, ParameterSchema } from "./parameters";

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
			inline,
			strictStruct({
				query: Schema.NonEmptyString,
				reference: SavedViewReference,
				kind: Schema.Literal("savedView"),
				result: Schema.optional(Schema.Literals(["count", "ids"])),
			}),
			plugin,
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

/** Names a document its client chose, such as a prefix of its SHA-256. */
const DocumentFingerprint = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));

/** A plugin frame's read, which may name a document it had the server `remember` instead of sending it. */
export const FrameExecutionRequest = strictStruct({
	...RequestValues,
	remember: Schema.optional(DocumentFingerprint),
	source: Schema.Union([
		ExecutionSource,
		strictStruct({
			fingerprint: DocumentFingerprint,
			kind: Schema.Literal("remembered"),
			query: Schema.optional(Schema.NonEmptyString),
		}),
	]),
});
export type FrameExecutionRequest = typeof FrameExecutionRequest.Type;
export const PluginExecutionRequest = strictStruct({
	source: PluginExecutionSource,
	...RequestValues,
});
export type PluginExecutionRequest = typeof PluginExecutionRequest.Type;
export const DescribeRequest = strictStruct({
	source: ExecutionSource,
	arguments: RequestValues.arguments,
});
export const PluginDescribeRequest = strictStruct({
	source: PluginExecutionSource,
	arguments: RequestValues.arguments,
});
export type PluginDescribeRequest = typeof PluginDescribeRequest.Type;

export const DescribeResponse = strictStruct({
	parameters: ParameterSchema,
	filter: Schema.Array(FilterField),
	sort: Schema.Array(
		strictStruct({
			...BrowseSort.fields,
			key: Schema.NonEmptyString,
			type: Schema.NullOr(BrowseSortValueType),
		}),
	),
});
