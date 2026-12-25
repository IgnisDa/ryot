import { ownerIdentityReference } from "@ryot-io/contract/modules/plugins/references";
import type { NamedQuery, RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { entityBrowserFields } from "@ryot-io/contract/modules/saved-views/entity-browser-fields";
import {
	EntityBrowserSavedViewSettings,
	ResultsTableSavedViewSettings,
	type SavedViewRenderer,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { and, column, entitySchemaPredicate, or, table } from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

export const prepareSavedViewDocument = (
	renderer: SavedViewRenderer,
	settings: unknown,
	document: RyotQLDocument,
): Result.Result<RyotQLDocument, Error> => {
	if (
		renderer.kind !== "kernel" ||
		!(
			renderer.name === "entity-browser" ||
			renderer.name === "collection-browser" ||
			renderer.name === "results-table"
		)
	) {
		return Result.succeed(document);
	}
	const decoded = Schema.decodeUnknownResult(
		Schema.Union([EntityBrowserSavedViewSettings, ResultsTableSavedViewSettings]),
	)(settings);
	if (Result.isFailure(decoded)) {
		return Result.fail(new Error("Invalid renderer settings"));
	}
	const config = decoded.success;
	if (
		config.controls?.search !== undefined &&
		document.parameters?.fields[config.controls.search]?.type !== "string"
	) {
		return Result.fail(new Error("Search must name a declared string parameter"));
	}
	if (
		(config.controls?.filter && document.controls?.filter === undefined) ||
		(config.controls?.sort && document.controls?.sort === undefined)
	) {
		return Result.fail(new Error("Renderer controls must be declared by the document"));
	}
	const source = document.queries[config.sourceName];
	if (source?.output.type !== "rows") {
		return Result.fail(new Error("Invalid saved source query"));
	}
	const entity = "subject" in config ? table("entity", config.subject.entityAlias) : undefined;
	const subject =
		"subject" in config && entity
			? or(
					...config.subject.schemas.map(({ slug, owner }) =>
						entitySchemaPredicate(entity, slug, ownerIdentityReference(owner)),
					),
				)
			: undefined;
	const reservedFields = entity
		? [
				{ expr: column(entity, "id"), key: entityBrowserFields.id },
				{ expr: column(entity, "name"), key: entityBrowserFields.name },
				{ expr: column(entity, "restriction"), key: entityBrowserFields.restriction },
				{ key: entityBrowserFields.owner, expr: column(entity, "entitySchemaPluginId") },
				{ key: entityBrowserFields.schema, expr: column(entity, "entitySchemaSlug") },
				{ key: entityBrowserFields.population, expr: column(entity, "populationStatus") },
				{ key: entityBrowserFields.translation, expr: column(entity, "translationStatus") },
			]
		: [];
	const prepare = (query: NamedQuery): Result.Result<NamedQuery, Error> => {
		if (query.output.type !== "rows") {
			return Result.fail(new Error("Browser sources must produce rows"));
		}
		for (const field of query.output.fields) {
			if (!("key" in field) || !reservedFields.some(({ key }) => key === field.key)) {
				continue;
			}
			return Result.fail(new Error(`Output '${field.key}' is reserved`));
		}
		return Result.succeed({
			...query,
			output: {
				...query.output,
				fields: [...query.output.fields, ...reservedFields],
				...(entity === undefined
					? {}
					: { presentation: { scope: "owner" as const, entityId: entityBrowserFields.id } }),
			},
		});
	};
	const selected = prepare(source);
	if (Result.isFailure(selected)) {
		return Result.fail(selected.failure);
	}
	const queries: Record<string, NamedQuery> = {
		...document.queries,
		[config.sourceName]: selected.success,
	};
	for (const name of ["librarySearch", "librarySimilar"]) {
		const query = document.queries[name];
		if (query === undefined) {
			continue;
		}
		if (!entity) {
			return Result.fail(new Error(`${name} requires an entity browser`));
		}
		const search = prepare(query);
		if (Result.isFailure(search)) {
			return Result.fail(search.failure);
		}
		queries[name] = search.success;
	}
	if (subject !== undefined) {
		for (const [name, query] of Object.entries(queries)) {
			queries[name] = {
				...query,
				where: query.where === undefined ? subject : and(query.where, subject),
			};
		}
	}
	const atomic = (
		value: Exclude<
			NonNullable<NonNullable<RyotQLDocument["controls"]>["filter"]>,
			{ kind: "composite" }
		>,
	) => (value.kind === "outputs" ? { ...value, query: value.query ?? config.sourceName } : value);
	const target = (
		value: NonNullable<RyotQLDocument["controls"]>["filter"],
	): NonNullable<RyotQLDocument["controls"]>["filter"] => {
		if (value === undefined) {
			return undefined;
		}
		if (value.kind !== "composite") {
			return atomic(value);
		}
		const [first, ...rest] = value.targets;
		return { ...value, targets: [atomic(first), ...rest.map(atomic)] };
	};
	return Result.succeed({
		...document,
		queries,
		...(document.controls === undefined
			? {}
			: {
					controls: {
						sort: target(document.controls.sort),
						filter: target(document.controls.filter),
					},
				}),
	});
};
