import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { identityTupleKey } from "@ryot-io/contract/modules/plugins/references";
import { bindPublicationArguments } from "@ryot-io/contract/modules/publications/bindings";
import type { PublicationDefinition } from "@ryot-io/contract/modules/publications/schemas";
import {
	resolvePluginDocument,
	type RyotQLDocument,
} from "@ryot-io/contract/modules/ryotql/authored";
import type { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import type { VisitorRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { PluginId } from "@ryot-io/contract/schema/brands";
import type { AppSchema } from "@ryot-io/contract/schema/property-schema";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Option, Result, Schema } from "effect";

const QueryKey = Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String]));
const decodeQueryKey = Schema.decodeUnknownOption(QueryKey);

/** The key a published plugin document gives one query of one manifest query. */
const queryKey = (manifestQuery: string, query: string) => identityTupleKey(manifestQuery, query);

/** The query a published plugin document key names within `manifestQuery`, or null. */
const manifestQueryName = (key: string, manifestQuery: string) =>
	Option.match(decodeQueryKey(key), {
		onNone: () => null,
		onSome: ([owner, query]) => (owner === manifestQuery ? query : null),
	});

const renamed = <Value>(
	values: Readonly<Record<string, Value>>,
	rename: (key: string) => null | string,
) =>
	Object.fromEntries(
		Object.entries(values).flatMap(([key, value]) => {
			const name = rename(key);
			return name === null ? [] : [[name, value]];
		}),
	);

/** Whether the owner's arguments and visitor parameters bind against one query's own parameters. */
const bindsOwnParameters = (
	parameters: AppSchema | undefined,
	definition: Pick<PublicationDefinition, "mode" | "arguments" | "visitorParameters">,
) => {
	const declared = (key: string) => Object.hasOwn(parameters?.fields ?? {}, key);
	return Result.isSuccess(
		bindPublicationArguments(parameters, {
			mode: definition.mode,
			visitorParameters: definition.visitorParameters.filter(declared),
			arguments: Object.fromEntries(
				Object.entries(definition.arguments).filter(([key]) => declared(key)),
			),
		}),
	);
};

/**
 * The document visitors of a plugin-route publication read: each visitor-runnable manifest query of
 * the published revision, in name order. A manifest query is visitor-runnable when its document
 * resolves, declares no controls, binds the owner's arguments and visitor parameters it declares
 * against its own parameters and rules, and declares no parameter an earlier runnable query
 * declares differently, since owner arguments share one namespace.
 */
export const publishedPluginDocument = (
	pluginId: PluginId,
	declarations: null | PluginManifest["queries"],
	definition: Pick<PublicationDefinition, "mode" | "arguments" | "visitorParameters">,
): RyotQLDocument => {
	const queries: Record<string, RyotQLDocument["queries"][string]> = {};
	const fields: Record<string, AppSchema["fields"][string]> = {};
	const rules: NonNullable<AppSchema["rules"]>[number][] = [];
	let unknownKeys: AppSchema["unknownKeys"];
	for (const [name, declaration] of Object.entries(declarations ?? {}).sort(([left], [right]) =>
		compareCodeUnits(left, right),
	)) {
		const resolved = resolvePluginDocument(pluginId, declaration.document);
		if (Result.isFailure(resolved)) {
			continue;
		}
		const { controls, parameters } = resolved.success;
		if (
			controls !== undefined ||
			!bindsOwnParameters(parameters, definition) ||
			Object.entries(parameters?.fields ?? {}).some(
				([key, field]) =>
					Object.hasOwn(fields, key) && stableStringify(fields[key]) !== stableStringify(field),
			) ||
			(parameters?.unknownKeys !== undefined &&
				unknownKeys !== undefined &&
				parameters.unknownKeys !== unknownKeys)
		) {
			continue;
		}
		for (const [query, value] of Object.entries(resolved.success.queries)) {
			queries[queryKey(name, query)] = value;
		}
		Object.assign(fields, parameters?.fields);
		for (const rule of parameters?.rules ?? []) {
			if (!rules.some((existing) => stableStringify(existing) === stableStringify(rule))) {
				rules.push(rule);
			}
		}
		unknownKeys ??= parameters?.unknownKeys;
	}
	return {
		queries,
		parameters: {
			fields,
			...(rules.length === 0 ? {} : { rules }),
			...(unknownKeys === undefined ? {} : { unknownKeys }),
		},
	};
};

/** The part of a published plugin document one manifest query declared, or null when it has none. */
export const manifestQueryDocument = (
	document: RyotQLDocument,
	manifestQuery: string,
): null | RyotQLDocument => {
	const queries = renamed(document.queries, (key) =>
		manifestQueryName(key, manifestQuery) === null ? null : key,
	);
	return Object.keys(queries).length === 0 ? null : { ...document, queries };
};

/** A visitor request for a manifest query, addressed to its queries in the published plugin document. */
export const manifestQueryRequest = (
	request: Omit<VisitorRequest, "query">,
	manifestQuery: string,
): Omit<VisitorRequest, "query"> =>
	request.pages === undefined
		? request
		: { ...request, pages: renamed(request.pages, (key) => queryKey(manifestQuery, key)) };

/** The results of one manifest query, named as the manifest query's own document names them. */
export const manifestQueryResponse = (
	response: RyotQLResponse,
	manifestQuery: string,
): RyotQLResponse => ({
	...response,
	data: renamed(response.data, (key) => manifestQueryName(key, manifestQuery)),
});
