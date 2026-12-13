import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { identityTupleKey } from "@ryot-io/contract/modules/plugins/references";
import { bindPublicationArguments } from "@ryot-io/contract/modules/publications/bindings";
import type { PublicationDefinition } from "@ryot-io/contract/modules/publications/schemas";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import type { VisitorRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { PluginId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Option, Result, Schema } from "effect";

import {
	declaredQueryParameters,
	type ResolvedDeclaredQuery,
	resolveDeclaredQuery,
} from "#modules/definitions/catalog";

const QueryKey = Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String]));
const decodeQueryKey = Schema.decodeUnknownOption(QueryKey);

export const queryKey = (manifestQuery: string, query: string) =>
	identityTupleKey(manifestQuery, query);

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
	parameters: undefined | PropertySchema,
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

type ScriptQuery = Extract<ResolvedDeclaredQuery, { readonly kind: "script" }>;

/**
 * What visitors of a plugin-route publication read: one document of each visitor-runnable manifest
 * query that declares a document, and each runnable one a script computes, in name order. A
 * manifest query is visitor-runnable when it resolves, declares no controls, binds the owner's
 * arguments and visitor parameters it declares against its own parameters and rules, and declares
 * no parameter an earlier runnable query declares differently, since owner arguments share one
 * namespace: the document's parameters.
 */
export const publishedPluginDocument = (
	pluginId: PluginId,
	declarations: null | PluginManifest["queries"],
	definition: Pick<PublicationDefinition, "mode" | "arguments" | "visitorParameters">,
) => {
	const queries: Record<string, RyotQLDocument["queries"][string]> = {};
	const scripts: Record<string, ScriptQuery> = {};
	const fields: Record<string, PropertySchema["fields"][string]> = {};
	const rules: NonNullable<PropertySchema["rules"]>[number][] = [];
	let unknownKeys: PropertySchema["unknownKeys"];
	for (const [name, declaration] of Object.entries(declarations ?? {}).sort(([left], [right]) =>
		compareCodeUnits(left, right),
	)) {
		const resolved = resolveDeclaredQuery(pluginId, declaration);
		if (
			resolved === null ||
			(resolved.kind === "document" && resolved.document.controls !== undefined)
		) {
			continue;
		}
		const parameters = declaredQueryParameters(resolved);
		if (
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
		if (resolved.kind === "script") {
			scripts[name] = resolved;
		} else {
			for (const [query, value] of Object.entries(resolved.document.queries)) {
				queries[queryKey(name, query)] = value;
			}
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
		scripts,
		document: {
			queries,
			parameters: {
				fields,
				...(rules.length === 0 ? {} : { rules }),
				...(unknownKeys === undefined ? {} : { unknownKeys }),
			},
		} satisfies RyotQLDocument,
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
