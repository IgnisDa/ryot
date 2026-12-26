import {
	browseExpressionDocument,
	type BrowseField,
	type EntitySchemaBrowse,
} from "@ryot-io/contract/modules/filters/browse";
import type { FilterValueType } from "@ryot-io/contract/modules/filters/schemas";
import type { ScalarExpression } from "@ryot-io/contract/modules/ryotql/authored";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import {
	authoredValidationBranches,
	storedValidationContext,
	validateAuthoredDocument,
} from "@ryot-io/ryotql/binding";
import {
	queryExpressionKind,
	savedViewDataSourceAccess,
	validateRyotQLDocument,
} from "@ryot-io/ryotql/validator";
import { Result } from "effect";

import { reservedBrowseFieldKeys } from "./browse";

const expectedKinds: Record<FilterValueType, string> = {
	text: "text",
	enum: "text",
	date: "date",
	rating: "number",
	number: "number",
	boolean: "boolean",
	"text-list": "json",
	"enum-list": "json",
};

const expressionBranches = (expression: ScalarExpression) =>
	Result.flatMap(validateAuthoredDocument(browseExpressionDocument(expression)), (validated) =>
		authoredValidationBranches(
			validated,
			storedValidationContext(() =>
				Result.fail(new Error("Browse expressions cannot select stored sources")),
			),
		),
	);

const branchesKind = (branches: readonly RyotQLDocument[]) => {
	const query = branches[0]?.queries["browse"];
	const field = query?.output.type === "rows" ? query.output.fields[0] : undefined;
	return query && field && "expr" in field
		? queryExpressionKind(query, field.expr, savedViewDataSourceAccess)
		: undefined;
};

export const browseExpressionKind = (expression: ScalarExpression) => {
	const branches = expressionBranches(expression);
	return Result.isFailure(branches) ? undefined : branchesKind(branches.success);
};

const expressionIssue = (
	key: string,
	expression: ScalarExpression,
	accepts: (kind: string | undefined) => boolean,
) => {
	const branches = expressionBranches(expression);
	if (Result.isFailure(branches)) {
		return `browse field '${key}' expression is invalid: ${branches.failure.message}`;
	}
	for (const document of branches.success) {
		const { error } = validateRyotQLDocument(document, savedViewDataSourceAccess);
		if (error) {
			return `browse field '${key}' expression is invalid: ${error}`;
		}
	}
	const kind = branchesKind(branches.success);
	return accepts(kind) ? undefined : `browse field '${key}' expression has kind '${kind}'`;
};

const browseKeyPattern = /^[a-z][A-Za-z0-9]*$/;

export const browseIssue = (browse: EntitySchemaBrowse): string | undefined => {
	const keys = new Set<string>();
	for (const browseField of browse.fields) {
		if (!browseKeyPattern.test(browseField.key)) {
			return `browse field key '${browseField.key}' must be camelCase letters and digits`;
		}
		if (reservedBrowseFieldKeys.includes(browseField.key)) {
			return `browse field key '${browseField.key}' is reserved`;
		}
		if (keys.has(browseField.key)) {
			return `browse field key '${browseField.key}' must be unique`;
		}
		keys.add(browseField.key);
		if (browseField.kind === "sort") {
			const issue = expressionIssue(
				browseField.key,
				browseField.expression,
				(kind) => kind !== undefined && kind !== "json",
			);
			if (issue) {
				return issue;
			}
			continue;
		}
		if (browseField.kind !== "value") {
			continue;
		}
		if ("choices" in browseField) {
			const values = browseField.choices.map(({ value }) => value);
			if (new Set(values).size !== values.length) {
				return `browse field '${browseField.key}' choices must be unique`;
			}
		}
		const listType = browseField.type === "enum-list" || browseField.type === "text-list";
		if (listType && browseField.sort) {
			return `browse field '${browseField.key}' of type ${browseField.type} cannot be sorted`;
		}
		if (browseField.sortExpression && !browseField.sort) {
			return `browse field '${browseField.key}' orders a sort it does not declare`;
		}
		for (const expression of [browseField.expression, browseField.sortExpression ?? []].flat()) {
			const issue = expressionIssue(
				browseField.key,
				expression,
				(kind) => kind === expectedKinds[browseField.type],
			);
			if (issue) {
				return issue;
			}
		}
	}
	return undefined;
};

const browseFieldShape = (browseField: BrowseField) => {
	if (browseField.kind === "value") {
		return `value:${browseField.type}`;
	}
	if (browseField.kind === "sort") {
		return `sort:${browseExpressionKind(browseField.expression)}`;
	}
	return browseField.kind === "relationship"
		? `relationship:${browseField.direction}`
		: browseField.kind;
};

/** Browse fields sharing a key across one source's entity schemas must merge consistently. */
export const browseConsistencyIssue = (
	entitySchemas: readonly {
		readonly slug: string;
		readonly browse?: undefined | EntitySchemaBrowse;
	}[],
): string | undefined => {
	const shapes = new Map<string, { readonly slug: string; readonly shape: string }>();
	for (const entitySchema of entitySchemas) {
		for (const browseField of entitySchema.browse?.fields ?? []) {
			const shape = browseFieldShape(browseField);
			const existing = shapes.get(browseField.key);
			if (existing && existing.shape !== shape) {
				return `Browse field '${browseField.key}' differs between entity schemas ${existing.slug} and ${entitySchema.slug}`;
			}
			shapes.set(browseField.key, { shape, slug: entitySchema.slug });
		}
	}
	return undefined;
};
