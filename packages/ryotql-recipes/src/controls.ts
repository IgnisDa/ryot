import { COLLECTION_MEMBERSHIP_SLUG } from "@ryot-io/contract/modules/collections/membership";
import {
	BROWSE_SUBJECT_ALIAS,
	type BrowseField,
	type EntitySchemaBrowse,
} from "@ryot-io/contract/modules/filters/browse";
import type { FilterField } from "@ryot-io/contract/modules/filters/schemas";
import {
	definitionOwner,
	ownerIdentityReference,
	type PluginPackageReference,
	type QueryOwnerReference,
} from "@ryot-io/contract/modules/plugins/references";
import type {
	Controls,
	NamedQuery,
	OutputControlField,
	Predicate,
	RyotQLDocument,
	ScalarExpression,
} from "@ryot-io/contract/modules/ryotql/authored";
import { controlTargets, mapScalarExpression } from "@ryot-io/contract/modules/ryotql/authored";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import {
	castBoolean,
	castDate,
	castNumber,
	castText,
	column,
	entitySchemaPredicate,
	literal,
	table,
} from "@ryot-io/ryotql";
import {
	compileFilter,
	type FilterTarget,
	outputFilterTargets,
	queryAliases,
} from "@ryot-io/ryotql/filters";
import { type CompiledSort, compileSort, type SortTarget } from "@ryot-io/ryotql/sort";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { DateTime, Result } from "effect";

import { nameSortTarget, reservedBrowseFieldKeys } from "./browse";
import { collectionsFilterTarget } from "./filters";
import { propertyFilterFields } from "./property-filter-fields";

const fail = (message: string) => Result.fail(new Error(message));
export type MembershipSource = {
	readonly collectionId: string;
	readonly propertiesSchema: PropertySchema;
};

export type ControlSchema = {
	readonly slug: string;
	readonly isEffective: boolean;
	readonly pluginId: null | string;
	readonly browse: null | EntitySchemaBrowse;
	readonly packageId: null | PluginPackageId;
	readonly pluginScope: null | PluginPackageReference["scope"];
};
type Target = NonNullable<Controls["filter"]>;
type AtomicTarget = Exclude<Target, { kind: "composite" }>;
export const membershipFieldPrefix = "membership.";
type ControlContext = {
	readonly memberships: readonly MembershipSource[];
	readonly arguments: Readonly<Record<string, unknown>>;
};

const membershipBinding = (
	query: NamedQuery,
	expression: ScalarExpression,
	argumentsValue: Readonly<Record<string, unknown>>,
) => {
	let unwrapped = expression;
	while (unwrapped.type === "cast") {
		unwrapped = unwrapped.expr;
	}
	if (
		unwrapped.type !== "jsonPath" ||
		unwrapped.expr.type !== "column" ||
		unwrapped.expr.field !== "properties"
	) {
		return fail("Membership fields must project relationship properties");
	}
	const alias = unwrapped.expr.tableAlias;
	const binding = [
		query.from,
		...(query.joins ?? []).flatMap((join) => (join.type === "jsonElements" ? [] : [join.table])),
	].find((reference) => reference.alias === alias);
	if (!binding || !("table" in binding) || binding.table !== "relationship") {
		return fail("Membership controls require a relationship binding");
	}
	const ids = new Set<string>();
	const state = { kernel: false, member: false };
	const value = (node: ScalarExpression) => {
		if (node.type === "literal") {
			return node.value;
		}
		if (node.type === "parameter") {
			return argumentsValue[node.name];
		}
		return undefined;
	};
	const equality = (candidate: ScalarExpression, other: ScalarExpression) => {
		if (candidate.type !== "column" || candidate.tableAlias !== alias) {
			return;
		}
		const selected = value(other);
		if (candidate.field === "targetEntityId" && typeof selected === "string") {
			ids.add(selected);
		}
		if (candidate.field === "relationshipSchemaSlug" && selected === COLLECTION_MEMBERSHIP_SLUG) {
			state.member = true;
		}
	};
	const visit = (predicate: Predicate): void => {
		if (predicate.type === "and") {
			for (const child of predicate.predicates) {
				visit(child);
			}
		}
		if (predicate.type === "comparison" && predicate.operator === "eq") {
			equality(predicate.left, predicate.right);
			equality(predicate.right, predicate.left);
		}
		if (
			predicate.type === "isNull" &&
			predicate.expr.type === "column" &&
			predicate.expr.tableAlias === alias &&
			predicate.expr.field === "relationshipSchemaPluginId"
		) {
			state.kernel = true;
		}
	};
	if (query.where !== undefined) {
		visit(query.where);
	}
	for (const join of query.joins ?? []) {
		if (join.type !== "jsonElements") {
			visit(join.on);
		}
	}
	const [collectionId] = ids;
	return state.member && state.kernel && ids.size === 1 && collectionId !== undefined
		? Result.succeed({ collectionId, path: unwrapped.path })
		: fail("Membership projection must bind one collection independently");
};

const membershipProjections = (
	target: Extract<AtomicTarget, { kind: "outputs" }>,
	projection: NamedQuery,
	argumentsValue: Readonly<Record<string, unknown>>,
) =>
	target.fields.flatMap((field) => {
		if (!field.key.startsWith(membershipFieldPrefix)) {
			return [];
		}
		const selected =
			projection.output.type === "rows"
				? projection.output.fields.find(
						(selection) => "key" in selection && selection.key === field.field,
					)
				: undefined;
		return [
			{
				field,
				binding:
					selected === undefined || !("expr" in selected)
						? fail("Membership field is not projected")
						: membershipBinding(projection, selected.expr, argumentsValue),
			},
		];
	});

export const membershipCollectionIds = (
	document: Pick<RyotQLDocument, "queries" | "controls">,
	argumentsValue: Readonly<Record<string, unknown>>,
) => {
	const ids = new Set<string>();
	for (const target of [document.controls?.filter, document.controls?.sort]) {
		for (const part of target === undefined ? [] : controlTargets(target)) {
			if (part.kind !== "outputs") {
				continue;
			}
			const projections =
				part.query === undefined
					? Object.values(document.queries)
					: [document.queries[part.query]].filter((query) => query !== undefined);
			for (const projection of projections) {
				for (const { binding } of membershipProjections(part, projection, argumentsValue)) {
					if (Result.isSuccess(binding)) {
						ids.add(binding.success.collectionId);
					}
				}
			}
		}
	}
	return [...ids];
};

type ResolvedControls = {
	readonly sorts: readonly SortTarget[];
	readonly filters: readonly FilterTarget[];
	readonly subject: undefined | { readonly entityAlias: string };
};

/** How a value field's sort value is displayed; null when it has no single display. */
export const browseValueType = (field: Extract<BrowseField, { readonly kind: "value" }>) => {
	if (field.type === "enum" || field.type === "enum-list" || field.type === "text-list") {
		return null;
	}
	return field.sharing?.about === "item" && field.sharing.as === "year" ? "year" : field.type;
};

const resolveBrowse = (
	target: Extract<AtomicTarget, { kind: "browse" }>,
	query: NamedQuery,
	schemas: readonly ControlSchema[],
) => {
	const aliases = queryAliases(query);
	const reference = [
		query.from,
		...(query.joins ?? []).flatMap((join) => (join.type === "jsonElements" ? [] : [join.table])),
	].find(({ alias }) => alias === target.alias);
	if (!reference || !("table" in reference) || reference.table !== "entity") {
		return fail(`Browse control alias '${target.alias}' must be an entity table`);
	}
	const selected: ControlSchema[] = [];
	for (const requested of target.schemas) {
		const schema = schemas.find((entry) => {
			if (!entry.isEffective || entry.slug !== requested.slug) {
				return false;
			}
			switch (requested.owner.kind) {
				case "self":
					return false;
				case "local":
					return entry.pluginId === requested.owner.pluginId;
				case "kernel":
					return entry.pluginId === null;
				case "package":
					return (
						entry.packageId === requested.owner.packageId &&
						entry.pluginScope === requested.owner.scope
					);
				default:
					return requested.owner satisfies never;
			}
		});
		if (!schema || selected.includes(schema)) {
			return fail(`Browse schema '${requested.slug}' is unavailable or duplicated`);
		}
		selected.push(schema);
	}
	const entity = table("entity", target.alias);
	const filters = new Map<string, FilterTarget>();
	const sorts = new Map<string, SortTarget>();

	for (const [index, schema] of selected.entries()) {
		const when = entitySchemaPredicate(
			entity,
			schema.slug,
			ownerIdentityReference(definitionOwner(schema.pluginId)),
		);
		for (const field of schema.browse?.fields ?? []) {
			if (reservedBrowseFieldKeys.includes(field.key)) {
				return fail(`Browse key '${field.key}' is reserved`);
			}
			const collisions = selected.some(
				(other) =>
					other.pluginId !== schema.pluginId &&
					other.browse?.fields.some((candidate) => candidate.key === field.key),
			);
			const key = collisions ? `${field.key}:${schema.pluginId ?? "kernel"}` : field.key;
			const names = new Map<string, string>();
			const inQuery = (expression: ScalarExpression) =>
				mapScalarExpression(expression, {
					alias: (alias) => {
						if (alias === BROWSE_SUBJECT_ALIAS) {
							return target.alias;
						}
						let renamed = names.get(alias);
						if (renamed === undefined) {
							renamed = `control${index}_${alias}`;
							while (aliases.includes(renamed)) {
								renamed = `_${renamed}`;
							}
							names.set(alias, renamed);
						}
						return renamed;
					},
				});
			const value =
				field.kind === "value" || field.kind === "sort" ? inQuery(field.expression) : undefined;
			if ((field.kind === "value" || field.kind === "sort") && field.sort && value) {
				const previous = sorts.get(key);
				const ordered =
					field.kind === "value" && field.sortExpression !== undefined
						? inQuery(field.sortExpression)
						: undefined;
				const branch =
					ordered === undefined ? { when, value } : { when, shown: value, value: ordered };
				sorts.set(key, {
					...field.sort,
					key,
					branches: previous ? [...previous.branches, branch] : [branch],
					type: field.kind === "sort" ? field.type : browseValueType(field),
				});
			}
			if (field.kind === "sort" || (field.kind === "value" && field.filter === false)) {
				continue;
			}
			const previous = filters.get(key);
			if (field.kind === "value" && value) {
				const {
					sort: __,
					filter: ____,
					sharing: ___,
					expression: _,
					sortExpression: _____,
					...spec
				} = field;
				const branch = { when, value };
				filters.set(key, {
					spec: { ...spec, key },
					branches: previous ? [...previous.branches, branch] : [branch],
				});
			} else if (field.kind === "relationship" || field.kind === "session-event") {
				const spec =
					field.kind === "relationship"
						? {
								key,
								kind: field.kind,
								label: field.label,
								direction: field.direction,
								relationship: {
									...field.relationship,
									owner: ownerIdentityReference(field.relationship.owner),
								},
							}
						: {
								...field,
								key,
								event: { ...field.event, owner: ownerIdentityReference(field.event.owner) },
							};
				const branch = { when, link: spec };
				filters.set(key, { spec, branches: previous ? [...previous.branches, branch] : [branch] });
			}
		}
	}
	return Result.succeed({
		sorts: [...sorts.values()],
		filters: [...filters.values()],
		subject: { entityAlias: target.alias },
	});
};

const bindings = (source: NamedQuery) =>
	new Map<string, unknown>([
		[source.from.alias, source.from] as const,
		...(source.joins ?? []).map((join) =>
			join.type === "jsonElements"
				? ([join.alias, { expr: join.expr, type: join.type }] as const)
				: ([join.table.alias, join.table] as const),
		),
	]);

const resolveAtomicControl = (
	target: undefined | AtomicTarget,
	query: NamedQuery,
	schemas: readonly ControlSchema[],
	document?: Pick<RyotQLDocument, "queries">,
	context?: ControlContext,
): Result.Result<ResolvedControls, Error> => {
	if (target === undefined) {
		return Result.succeed({ sorts: [], filters: [], subject: undefined });
	}
	if (target.kind === "browse") {
		return resolveBrowse(target, query, schemas);
	}
	const projection = target.query === undefined ? query : document?.queries[target.query];
	if (projection?.output.type !== "rows") {
		return fail("Output controls require a named rows projection");
	}

	const current = bindings(query);
	for (const [alias, reference] of bindings(projection)) {
		if (stableStringify(current.get(alias)) !== stableStringify(reference)) {
			return fail(`Control projection alias '${alias}' has incompatible table bindings`);
		}
	}
	const memberships = new Map(
		(context === undefined ? [] : membershipProjections(target, projection, context.arguments)).map(
			({ field, binding }) => [field, binding] as const,
		),
	);
	const fields: OutputControlField[] = [];
	for (const field of target.fields) {
		const binding = memberships.get(field);
		if (binding === undefined || context === undefined) {
			fields.push(field);
			continue;
		}
		if (Result.isFailure(binding)) {
			return Result.fail(binding.failure);
		}
		const source = context.memberships.find(
			({ collectionId }) => collectionId === binding.success.collectionId,
		);
		if (source === undefined) {
			return fail("Membership projection must bind an authorized collection");
		}
		const property = field.key.slice(membershipFieldPrefix.length);
		if (binding.success.path.length !== 1 || binding.success.path[0] !== property) {
			return fail("Membership field must match its stored property");
		}
		const schema = source.propertiesSchema;
		const resolved = propertyFilterFields(schema, [{ property, field: field.field }]);
		if (Result.isFailure(resolved)) {
			return Result.fail(resolved.failure);
		}
		const [authoritative] = resolved.success;
		if (!authoritative || authoritative.type !== field.type) {
			return fail(`Membership field '${property}' differs from its stored schema`);
		}
		fields.push({
			...authoritative,
			key: field.key,
			...(field.sort === undefined ? {} : { sort: field.sort }),
		});
	}
	for (const field of fields) {
		if (field.sort !== undefined && (field.type === "text-list" || field.type === "enum-list")) {
			return fail(`Field '${field.key}' cannot be sorted`);
		}
	}
	const metadata = new Map(
		fields.flatMap((field) => (field.sort === undefined ? [] : [[field.key, field.sort] as const])),
	);
	return Result.map(
		outputFilterTargets(
			{ ...projection, output: projection.output },
			fields.map(({ sort: _, ...field }) => field),
		),
		(filters) => ({
			filters,
			subject: undefined,
			sorts: filters.flatMap(({ spec, branches }): SortTarget[] => {
				const [branch] = branches;
				if (
					spec.kind !== "value" ||
					spec.type === "text-list" ||
					spec.type === "enum-list" ||
					branch.value === undefined
				) {
					return [];
				}
				let value = castText(branch.value);
				if (spec.type === "number" || spec.type === "rating") {
					value = castNumber(branch.value);
				}
				if (spec.type === "boolean") {
					value = castBoolean(branch.value);
				}
				if (spec.type === "date") {
					value = castDate(branch.value);
				}
				return [
					{
						...(metadata.get(spec.key) ?? {
							label: spec.label,
							ascending: "Ascending",
							descending: "Descending",
							defaultDirection: "asc" as const,
						}),
						key: spec.key,
						branches: [{ value }],
						type: spec.type === "enum" ? null : spec.type,
					},
				];
			}),
		}),
	);
};

export const resolveControl = (
	target: Target | undefined,
	query: NamedQuery,
	schemas: readonly ControlSchema[],
	document?: Pick<RyotQLDocument, "queries">,
	context?: ControlContext,
): Result.Result<ResolvedControls, Error> => {
	const targets = target === undefined ? [] : controlTargets(target);
	const filters: FilterTarget[] = [];
	const sorts: SortTarget[] = [];
	let subject: ResolvedControls["subject"];
	for (const part of targets) {
		const resolved = resolveAtomicControl(part, query, schemas, document, context);
		if (Result.isFailure(resolved)) {
			return Result.fail(resolved.failure);
		}
		if (resolved.success.subject !== undefined) {
			if (subject !== undefined && subject.entityAlias !== resolved.success.subject.entityAlias) {
				return fail("Composite controls have ambiguous subjects");
			}
			subject = resolved.success.subject;
		}
		filters.push(...resolved.success.filters);
		sorts.push(...resolved.success.sorts);
	}
	if (subject !== undefined) {
		filters.unshift(collectionsFilterTarget);
		sorts.unshift(nameSortTarget(table("entity", subject.entityAlias)));
	}
	if (new Set(filters.map(({ spec }) => spec.key)).size !== filters.length) {
		return fail("Control filter keys must be unique");
	}
	if (
		new Set(sorts.flatMap(({ key }) => [`${key}-asc`, `${key}-desc`])).size !==
		sorts.length * 2
	) {
		return fail("Control sort IDs must be unique");
	}
	return Result.succeed({ sorts, filters, subject });
};

const describeOwner = (owner: QueryOwnerReference) => {
	if (owner.kind === "kernel") {
		return Result.succeed(definitionOwner(null));
	}
	if (owner.kind === "local") {
		return Result.succeed(definitionOwner(owner.pluginId));
	}
	return fail("Control metadata contains an unresolved owner");
};

export const describeFilterFields = (
	controls: ResolvedControls,
): Result.Result<readonly FilterField[], Error> =>
	Result.all(
		controls.filters.map(({ spec }) => {
			if (spec.kind === "value") {
				return Result.succeed({ ...spec, field: spec.key });
			}
			if (spec.kind === "relationship") {
				return Result.map(describeOwner(spec.relationship.owner), (owner) => ({
					...spec,
					relationship: { ...spec.relationship, owner },
				}));
			}
			return Result.map(describeOwner(spec.event.owner), (owner) => ({
				...spec,
				event: { ...spec.event, owner },
			}));
		}),
	);

export const compileControlFilter = (
	controls: ResolvedControls,
	query: NamedQuery,
	filter: Parameters<typeof compileFilter>[0]["filter"],
	now: Date,
) =>
	compileFilter({
		filter,
		source: query,
		targets: controls.filters,
		subject: controls.subject,
		now: DateTime.makeUnsafe(now),
	});

export const compileControlSort = (
	controls: ResolvedControls,
	choice: string,
): Result.Result<CompiledSort, Error> =>
	compileSort(
		controls.sorts,
		choice,
		controls.subject === undefined
			? literal(null)
			: column(table("entity", controls.subject.entityAlias), "id"),
	);

export const hasMembershipControls = (document: Pick<RyotQLDocument, "controls">) =>
	[document.controls?.filter, document.controls?.sort].some(
		(target) =>
			target !== undefined &&
			controlTargets(target).some(
				(part) =>
					part.kind === "outputs" &&
					part.fields.some(({ key }) => key.startsWith(membershipFieldPrefix)),
			),
	);
