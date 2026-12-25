import { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import {
	collectionFieldsToPropertySchema,
	decodeCollectionFields,
	type KeyedCollectionField,
} from "@ryot-io/contract/modules/collections/fields";
import { EnrichmentState } from "@ryot-io/contract/modules/entities/schemas";
import {
	collectionPagePath,
	PluginClientCollectionPages,
} from "@ryot-io/contract/modules/plugins/manifest";
import {
	definitionOwner,
	ownerIdentityReference,
} from "@ryot-io/contract/modules/plugins/references";
import type { Controls } from "@ryot-io/contract/modules/ryotql/authored";
import { encodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import {
	SavedViewDisplayValue,
	type SavedViewTableColumn,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { EntityId, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import {
	type AppPropertyDefinition,
	getOrderedPropertySchemaFieldEntries,
	type PropertySchema as PropertySchemaValue,
} from "@ryot-io/contract/schema/property-schema";
import { type DisplayText, Message, stampNamespace } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { Recipe } from "@ryot-io/ryotql";
import {
	and,
	ascending,
	castNumber,
	castText,
	coalesce,
	column,
	concat,
	conditional,
	contains,
	countAll,
	defineRecipe,
	document,
	entitySchemaPredicate,
	eq,
	exists,
	first,
	groupAscending,
	inArray,
	isNotNull,
	isNull,
	join,
	jsonPath,
	literal,
	not,
	rows,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedMeasure,
	selectedOptionalRow,
	selectedRows,
	selectRecipe,
	table,
} from "@ryot-io/ryotql";
import { filter, parameters, sort } from "@ryot-io/ryotql/authoring";
import { Result, Schema } from "effect";

import {
	type BrowseSchema,
	ENTITY_IDS_PAGE_SIZE,
	type EntityIdsResult,
	nameOutputField,
} from "./browse";
import { collectionMembershipPredicate } from "./collection-membership";
import { membershipFieldPrefix } from "./controls";
import { decodeRowPresentations } from "./presentations";
import { propertyFilterFields } from "./property-filter-fields";

const MembershipProperties = Schema.Record(Schema.String, JsonValue);

const collectionMembershipTables = () => {
	const membership = table("relationship", "collectionMembership");
	const entity = table("entity", "collectionMember");
	const ownerPlugin = table("plugin", "collectionMemberOwnerPlugin");
	const memberSchema = table("entitySchema", "collectionMemberSchema");
	return {
		entity,
		membership,
		ownerPlugin,
		memberSchema,
		entityJoin: join(
			"inner",
			entity,
			eq(column(membership, "sourceEntityId"), column(entity, "id")),
		),
		/** Cursor-paged groupings need scalar values; schema names carry no parameters, so these rebuild it. */
		typeLabelKey: selectedField(
			castText(jsonPath(column(memberSchema, "name"), "key")),
			Schema.NullOr(Schema.String),
		),
		ownerPluginJoin: join(
			"left",
			ownerPlugin,
			eq(column(entity, "entitySchemaPluginId"), column(ownerPlugin, "id")),
		),
		typeLabelNamespace: selectedField(
			castText(jsonPath(column(memberSchema, "name"), "namespace")),
			Schema.NullOr(Schema.String),
		),
		memberSchemaJoin: join(
			"left",
			memberSchema,
			and(
				eq(column(memberSchema, "slug"), column(entity, "entitySchemaSlug")),
				eq(
					coalesce(column(memberSchema, "pluginId"), literal("")),
					coalesce(column(entity, "entitySchemaPluginId"), literal("")),
				),
			),
		),
	};
};

/** The member type filter value: the stable owner and schema identity, never rendered text. */
export const collectionMemberTypeValue = (input: {
	readonly entitySchemaSlug: string;
	readonly ownerPluginId: null | string;
}) => `${input.ownerPluginId ?? ""}/${input.entitySchemaSlug}`;

type CollectionMemberFields = {
	readonly schemas: readonly BrowseSchema[];
	readonly groups: CollectionMembersAggregateResult;
	readonly membershipPropertiesSchema: null | PropertySchemaValue;
};

export const collectionControlFields = (schema: null | PropertySchemaValue) =>
	schema === null
		? []
		: getOrderedPropertySchemaFieldEntries(schema.fields).flatMap(([property, definition]) => {
				if (definition.secret === true) {
					return [];
				}
				const key = `${membershipFieldPrefix}${property}`;
				const result = propertyFilterFields(schema, [{ property, field: key }]);
				return Result.isFailure(result)
					? []
					: result.success.map((field) => Object.assign({}, field, { key }));
			});

/** The member's served entity schema name, or its slug when the schema is no longer readable. */
const collectionTypeLabel = (input: {
	readonly entitySchemaSlug: string;
	readonly typeLabelKey: null | string;
	readonly typeLabelNamespace: null | string;
}): DisplayText =>
	input.typeLabelKey === null || input.typeLabelNamespace === null
		? input.entitySchemaSlug
		: { key: input.typeLabelKey, namespace: input.typeLabelNamespace };

const displayKindForMembershipField = (
	field: AppPropertyDefinition,
): SavedViewTableColumn["displayKind"] => {
	if (field.type === "string" || field.type === "enum") {
		return "text";
	}
	if (field.type === "number" || field.type === "integer") {
		return "number";
	}
	if (field.type === "boolean") {
		return "boolean";
	}
	if (field.type === "date" || field.type === "datetime") {
		return "date";
	}
	return "json";
};

type CollectionMemberColumnDescriptor = {
	readonly column: SavedViewTableColumn;
	readonly source: "name" | "type" | { readonly property: string };
};

const collectionMemberColumnDescriptors = (
	membershipPropertiesSchema: null | PropertySchemaValue,
): readonly CollectionMemberColumnDescriptor[] => {
	const fields = getOrderedPropertySchemaFieldEntries(
		membershipPropertiesSchema?.fields ?? {},
	).filter(([, definition]) => definition.secret !== true);
	const usedKeys = new Set(fields.map(([field]) => field));
	const fixedKey = (base: string) => {
		let key = base;
		while (usedKeys.has(key)) {
			key = `_${key}`;
		}
		usedKeys.add(key);
		return key;
	};
	return [
		{
			source: "name",
			column: {
				displayKind: "text",
				field: fixedKey("name"),
				label: kernelMessage("recipe.collections.name"),
			},
		},
		{
			source: "type",
			column: {
				displayKind: "text",
				field: fixedKey("type"),
				label: kernelMessage("recipe.collections.type"),
			},
		},
		...fields.map(([field, definition]) => ({
			source: { property: field },
			column: {
				field,
				label: definition.label,
				displayKind: displayKindForMembershipField(definition),
			},
		})),
	];
};

export const collectionMemberTableColumns = (
	membershipPropertiesSchema: null | PropertySchemaValue,
): readonly SavedViewTableColumn[] =>
	collectionMemberColumnDescriptors(membershipPropertiesSchema).map(
		({ column: tableColumn }) => tableColumn,
	);

const decodeDisplayValue = Schema.decodeUnknownResult(SavedViewDisplayValue);

const displayValue = (
	value: JsonValue | undefined,
	displayKind: SavedViewDisplayValue["displayKind"],
) =>
	Result.getOrElse(decodeDisplayValue({ displayKind, value: value ?? null }), () =>
		Result.getOrThrow(decodeDisplayValue({ displayKind, value: null })),
	);

const collectionMemberCells = (
	member: {
		readonly name: string;
		readonly entitySchemaSlug: string;
		readonly typeLabelKey: null | string;
		readonly typeLabelNamespace: null | string;
		readonly properties: Readonly<Record<string, JsonValue>>;
	},
	membershipPropertiesSchema: null | PropertySchemaValue,
) => {
	const typeLabel = collectionTypeLabel(member);
	return collectionMemberColumnDescriptors(membershipPropertiesSchema).map(
		({ source, column: tableColumn }) => {
			let rawValue: JsonValue | undefined;
			if (source === "name") {
				rawValue = member.name;
			} else if (source === "type") {
				rawValue = typeLabel;
			} else {
				rawValue = member.properties[source.property];
			}
			return {
				key: tableColumn.field,
				label: tableColumn.label,
				value: displayValue(rawValue, tableColumn.displayKind),
			};
		},
	);
};

export const collectionSubjectsDocument = (() => {
	const subjectParameters = parameters({
		fields: {
			collectionId: {
				type: "string",
				validation: { required: true },
				reference: { kind: "entity-id" },
				description: "Owned collection ID",
				label: kernelMessage("recipe.parameter.collection"),
			},
		},
	});
	const subject = table("entity", "subject");
	const membership = table("relationship", "membership");
	return {
		subjectAlias: subject.alias,
		document: {
			parameters: subjectParameters.schema,
			...document({
				subjects: rows(subject, {
					fields: [],
					orderBy: [
						ascending(column(membership, "collectionRank")),
						ascending(column(subject, "id")),
					],
					joins: [
						join(
							"inner",
							membership,
							collectionMembershipPredicate(membership, {
								member: column(subject, "id"),
								collection: subjectParameters.value("collectionId"),
							}),
						),
					],
				}),
			}),
		},
	};
})();

export const allCollectionsRecipe = (() => {
	const collection = table("entity", "collection");
	return defineRecipe({
		map: ({ collections }) => Result.succeed(collections),
		queries: {
			collections: selectedRows(collection, {
				limit: 20,
				orderBy: [ascending(column(collection, "name"))],
				where: entitySchemaPredicate(collection, "collection", { kind: "kernel" }),
				selection: {
					id: selectedField(column(collection, "id"), EntityId),
					name: selectedField(column(collection, "name"), Schema.String),
				},
			}),
		},
	});
})();

export const collectionMembershipTargetRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.entity"),
			},
		},
	});

	const entity = table("entity", "collectionMembershipTarget");
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ target }) => Result.succeed(target ?? null),
		queries: {
			target: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				where: eq(column(entity, "id"), recipeParameters.value("entityId")),
				selection: {
					name: selectedField(column(entity, "name"), Schema.String),
					restriction: selectedField(column(entity, "restriction"), Schema.NullOr(Message)),
				},
			}),
		},
	});
})();

export const collectionPickerRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				description: "Query entityId",
				label: kernelMessage("recipe.parameter.entity"),
			},
			search: {
				type: "string",
				defaultValue: "",
				description: "Query search",
				label: kernelMessage("recipe.parameter.search"),
			},
		},
	});

	const collection = table("entity", "collectionOption");
	const membership = table("relationship", "optionMembership");
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ collections }) =>
			Result.succeed({
				...collections,
				items: collections.items.map(({ membershipFields, ...item }) => ({
					...item,
					/** Whether adding an item asks for details first. */
					hasFields:
						collectionHeaderFields(membershipFields ?? undefined).membershipPropertiesSchema !==
						null,
				})),
			}),
		queries: {
			collections: selectedRows(collection, {
				limit: 30,

				orderBy: [ascending(column(collection, "name")), ascending(column(collection, "id"))],
				where: and(
					entitySchemaPredicate(collection, "collection", { kind: "kernel" }),
					eq(column(collection, "ownership"), literal("own")),
					contains(column(collection, "name"), recipeParameters.value("search")),
				),
				selection: {
					id: selectedField(column(collection, "id"), EntityId),
					name: selectedField(column(collection, "name"), Schema.String),
					membershipFields: selectedField(
						jsonPath(column(collection, "properties"), "membershipFields"),
						Schema.NullOr(JsonValue),
					),
					added: selectedField(
						conditional(
							not(
								recipeParameters.whenSet(
									"entityId",
									not(
										exists(membership, {
											where: collectionMembershipPredicate(membership, {
												collection: column(collection, "id"),
												member: recipeParameters.value("entityId"),
											}),
										}),
									),
								),
							),
							literal(true),
							literal(false),
						),
						Schema.Boolean,
					),
				},
			}),
		},
	});
})();

export type CollectionPickerResult = Recipe.Success<typeof collectionPickerRecipe>;

const collectionHeaderFields = (
	rawFields: JsonValue | undefined,
): {
	readonly fields: null | ReadonlyArray<KeyedCollectionField>;
	readonly membershipPropertiesSchema: null | PropertySchemaValue;
} => {
	const fields = decodeCollectionFields(rawFields);
	if (Result.isFailure(fields)) {
		return { fields: null, membershipPropertiesSchema: null };
	}
	return {
		fields: fields.success,
		membershipPropertiesSchema:
			fields.success.length === 0 ? null : collectionFieldsToPropertySchema(fields.success),
	};
};

export const collectionHeaderRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			collectionId: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.collection"),
			},
		},
	});

	const collection = table("entity", "collectionHeader");
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ collection: header }) => {
			if (header === undefined) {
				return Result.succeed(null);
			}
			const description = header.properties["description"];
			return Result.succeed({
				name: header.name,
				entityId: header.entityId,
				...collectionHeaderFields(header.properties["membershipFields"]),
				description: typeof description === "string" && description !== "" ? description : null,
			});
		},
		queries: {
			collection: selectedOptionalRow(collection, {
				orderBy: [ascending(column(collection, "id"))],
				where: and(
					eq(column(collection, "id"), recipeParameters.value("collectionId")),
					eq(column(collection, "entitySchemaSlug"), literal("collection")),
					isNull(column(collection, "entitySchemaPluginId")),
				),
				selection: {
					entityId: selectedField(column(collection, "id"), EntityId),
					name: selectedField(column(collection, "name"), Schema.String),
					properties: selectedField(column(collection, "properties"), MembershipProperties),
				},
			}),
		},
	});
})();

export type CollectionHeaderResult = Recipe.Success<typeof collectionHeaderRecipe>;

export const collectionMembershipRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.entity"),
			},
			collectionId: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.collection"),
			},
		},
	});

	const membership = table("relationship", "collectionMembership");
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ membership: row }) => {
			if (row === undefined) {
				return Result.succeed(null);
			}
			const { rank: _rank, ...properties } = row.properties;
			return Result.succeed({ properties });
		},
		queries: {
			membership: selectedOptionalRow(membership, {
				orderBy: [ascending(column(membership, "id"))],
				selection: {
					properties: selectedField(column(membership, "properties"), MembershipProperties),
				},
				where: collectionMembershipPredicate(membership, {
					member: recipeParameters.value("entityId"),
					collection: recipeParameters.value("collectionId"),
				}),
			}),
		},
	});
})();

export type CollectionMembershipResult = Recipe.Success<typeof collectionMembershipRecipe>;

const collectionRecipe = (input?: CollectionMemberFields) => {
	const recipeParameters = parameters({
		fields: {
			searchText: {
				type: "string",
				description: "Member name contains",
				label: kernelMessage("recipe.parameter.search"),
			},
			source: {
				type: "string",
				validation: { required: true },
				reference: { kind: "entity-source" },
				label: kernelMessage("recipe.parameter.source"),
				description: "Encoded collection entity source",
			},
			collectionId: {
				type: "string",
				validation: { required: true },
				reference: { kind: "entity-id" },
				description: "Stored collection selection",
				label: kernelMessage("recipe.parameter.collection"),
			},
		},
	});
	const source = recipeParameters.sourceEntity("source", "collectionSource");
	const { entity, membership, typeLabelKey, memberSchemaJoin, typeLabelNamespace } =
		collectionMembershipTables();
	const collection = table("entity", "collectionOrder");
	const joins = [
		join("inner", entity, eq(column(source, "entityId"), column(entity, "id"))),
		join(
			"inner",
			membership,
			collectionMembershipPredicate(membership, {
				member: column(entity, "id"),
				collection: recipeParameters.value("collectionId"),
			}),
		),
		memberSchemaJoin,
	];
	const where = and(
		recipeParameters.whenSet(
			"searchText",
			contains(column(entity, "name"), recipeParameters.value("searchText")),
		),
		filter(),
	);
	const membershipFields = collectionControlFields(input?.membershipPropertiesSchema ?? null);
	const projectedProperties = Object.fromEntries(
		membershipFields.map((field) => [
			field.field,
			selectedField(
				jsonPath(column(membership, "properties"), field.field.slice(membershipFieldPrefix.length)),
				JsonValue,
			),
		]),
	);
	type OutputControlField = Extract<
		NonNullable<Controls["filter"]>,
		{ readonly kind: "outputs" }
	>["fields"][number];
	const addedAtField: OutputControlField = {
		type: "date",
		kind: "value",
		field: "addedAt",
		key: "date-added",
		label: kernelMessage("recipe.collections.date-added"),
		sort: {
			defaultDirection: "desc",
			ascending: kernelMessage("recipe.collections.oldest-first"),
			descending: kernelMessage("recipe.collections.newest-first"),
			label: kernelMessage("recipe.collections.date-added-to-collection"),
		},
	};
	const [memberType, ...otherMemberTypes] = (input?.groups.items ?? []).map((group) => ({
		label: group.typeLabel,
		value: collectionMemberTypeValue(group),
	}));
	const outputFields: readonly OutputControlField[] = [
		...(memberType === undefined
			? []
			: [
					{
						type: "enum",
						kind: "value",
						key: "member-type",
						field: "member-type",
						choices: [memberType, ...otherMemberTypes],
						label: kernelMessage("recipe.collections.type"),
					} as const,
				]),
		addedAtField,
		...membershipFields,
	];
	const outputs = { kind: "outputs", query: "members", fields: outputFields } as const;
	const [schema, ...otherSchemas] = (input?.schemas ?? []).map(({ slug, pluginId }) => ({
		slug,
		owner: ownerIdentityReference(definitionOwner(pluginId)),
	}));
	const target: NonNullable<Controls["filter"]> =
		schema === undefined
			? outputs
			: {
					kind: "composite",
					targets: [
						{ kind: "browse", alias: entity.alias, schemas: [schema, ...otherSchemas] },
						outputs,
					],
				};
	const sortOutputs = { kind: "outputs", query: "members", fields: [addedAtField] } as const;
	const sortTarget: NonNullable<Controls["sort"]> =
		schema === undefined
			? { ...sortOutputs, fields: [nameOutputField, addedAtField] }
			: {
					kind: "composite",
					targets: [
						{ kind: "browse", alias: entity.alias, schemas: [schema, ...otherSchemas] },
						sortOutputs,
					],
				};

	const members = selectedRows(source, {
		joins,
		where,
		limit: 20,
		presentation: { scope: "owner", entityId: "entityId" },
		orderBy: sort([ascending(column(source, "rank")), ascending(column(entity, "id"))]),
		selection: {
			...projectedProperties,
			typeLabelKey,
			typeLabelNamespace,
			entityId: selectedField(column(entity, "id"), EntityId),
			name: selectedField(column(entity, "name"), Schema.String),
			addedAt: selectedField(column(membership, "createdAt"), Schema.String),
			restriction: selectedField(column(entity, "restriction"), Schema.NullOr(Message)),
			properties: selectedField(column(membership, "properties"), MembershipProperties),
			entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
			populationStatus: selectedField(column(entity, "populationStatus"), EnrichmentState),
			translationStatus: selectedField(column(entity, "translationStatus"), EnrichmentState),
			ownerPluginId: selectedField(
				column(entity, "entitySchemaPluginId"),
				Schema.NullOr(Schema.String),
			),
			"member-type": selectedField(
				concat(
					coalesce(castText(column(entity, "entitySchemaPluginId")), literal("")),
					literal("/"),
					column(entity, "entitySchemaSlug"),
				),
				Schema.String,
			),
			orderRevision: selectedField(
				coalesce(
					first(collection, {
						orderBy: [ascending(column(collection, "id"))],
						select: column(collection, "collectionOrderRevision"),
						where: eq(column(collection, "id"), recipeParameters.value("collectionId")),
					}),
					literal(0),
				),
				Schema.Int,
			),
		},
	});
	return defineRecipe({
		parameters: recipeParameters.schema,
		controls: { filter: target, sort: sortTarget },
		queries: {
			count: selectedAggregate(source, {
				joins,
				where,
				measures: {
					total: selectedMeasure(
						{ function: "countDistinct", expr: column(entity, "id") },
						Schema.Finite,
					),
				},
			}),
			memberIds: selectedRows(source, {
				joins,
				where,
				limit: ENTITY_IDS_PAGE_SIZE,
				orderBy: [ascending(column(entity, "id"))],
				selection: { entityId: selectedField(column(entity, "id"), EntityId) },
			}),
			ordered: selectedRows(source, {
				joins,
				where,
				limit: ENTITY_IDS_PAGE_SIZE,
				orderBy: sort([ascending(column(source, "rank")), ascending(column(entity, "id"))]),
				selection: {
					entityId: selectedField(column(entity, "id"), EntityId),
					membershipId: selectedField(column(membership, "id"), Schema.String),
					properties: selectedField(column(membership, "properties"), MembershipProperties),
				},
			}),
			members: {
				document: members.document,
				decodeResult: (result: unknown) =>
					Result.flatMap(members.decodeResult(result), (page) =>
						Result.map(decodeRowPresentations(result), (presentations) => ({
							pageInfo: page.pageInfo,
							stale: page.pageInfo.stale ?? false,
							orderRevision:
								page.items[0]?.orderRevision ??
								Object.values(page.pageInfo.sourceRevisions ?? {})[0] ??
								0,
							items: page.items.map((member, index) => ({
								name: member.name,
								entityId: member.entityId,
								restriction: member.restriction,
								ownerPluginId: member.ownerPluginId,
								entitySchemaSlug: member.entitySchemaSlug,
								sortValue: presentations[index]?.sortValue ?? null,
								presentation: presentations[index]?.presentation ?? null,
								cells: collectionMemberCells(member, input?.membershipPropertiesSchema ?? null),
								sync: {
									populationStatus: member.populationStatus,
									translationStatus: member.translationStatus,
								},
							})),
						})),
					),
			},
		},
	});
};
export const collectionMembersRecipe = (input?: { readonly fields?: CollectionMemberFields }) =>
	selectRecipe(collectionRecipe(input?.fields), "members");
export const collectionMemberIdsRecipe = (input?: { readonly fields?: CollectionMemberFields }) => {
	const recipe = selectRecipe(collectionRecipe(input?.fields), "memberIds");
	return {
		...recipe,
		decode: (response: unknown) =>
			Result.map(recipe.decode(response), (page): EntityIdsResult => ({
				...page,
				items: page.items.map(({ entityId }) => entityId),
			})),
	};
};
/** Members in the collection's own order or the chosen sort, with their membership fields. */
export const collectionOrderRecipe = (input?: { readonly fields?: CollectionMemberFields }) =>
	selectRecipe(collectionRecipe(input?.fields), "ordered");
export const collectionMembersCountRecipe = (input?: {
	readonly fields?: CollectionMemberFields;
}) => {
	const recipe = selectRecipe(collectionRecipe(input?.fields), "count");
	return {
		...recipe,
		decode: (response: unknown) => Result.map(recipe.decode(response), ({ total }) => total),
	};
};
export type CollectionMembersResult = Recipe.Success<ReturnType<typeof collectionMembersRecipe>>;
export const collectionMembersAggregateRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			source: {
				type: "string",
				validation: { required: true },
				reference: { kind: "entity-source" },
				label: kernelMessage("recipe.parameter.source"),
				description: "Encoded collection entity source",
			},
			collectionId: {
				type: "string",
				validation: { required: true },
				reference: { kind: "entity-id" },
				description: "Stored collection selection",
				label: kernelMessage("recipe.parameter.collection"),
			},
		},
	});
	const source = recipeParameters.sourceEntity("source", "collectionAggregateSource");
	const {
		entity,
		membership,
		entityJoin,
		ownerPlugin,
		typeLabelKey,
		ownerPluginJoin,
		memberSchemaJoin,
		typeLabelNamespace,
	} = collectionMembershipTables();
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ aggregate }) =>
			Result.succeed({
				...aggregate,
				items: aggregate.items.map(
					({
						ownerNameKey,
						typeLabelKey: key,
						ownerNameNamespace,
						typeLabelNamespace: namespace,
						...group
					}) => ({
						...group,
						ownerName:
							ownerNameKey === null || ownerNameNamespace === null
								? null
								: { key: ownerNameKey, namespace: ownerNameNamespace },
						typeLabel: collectionTypeLabel({
							typeLabelKey: key,
							typeLabelNamespace: namespace,
							entitySchemaSlug: group.entitySchemaSlug,
						}),
					}),
				),
			}),
		queries: {
			aggregate: selectedAggregate(source, {
				limit: 100,
				measures: { count: countAll },
				orderBy: [groupAscending("ownerPluginId"), groupAscending("entitySchemaSlug")],
				joins: [
					join(
						"inner",
						membership,
						collectionMembershipPredicate(membership, {
							member: column(source, "entityId"),
							collection: recipeParameters.value("collectionId"),
						}),
					),
					entityJoin,
					ownerPluginJoin,
					memberSchemaJoin,
				],
				groupBy: {
					typeLabelKey,
					typeLabelNamespace,
					entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
					ownerPluginId: selectedField(
						column(entity, "entitySchemaPluginId"),
						Schema.NullOr(Schema.String),
					),
					ownerNameKey: selectedField(
						castText(jsonPath(column(ownerPlugin, "name"), "key")),
						Schema.NullOr(Schema.String),
					),
					ownerNameNamespace: selectedField(
						castText(jsonPath(column(ownerPlugin, "name"), "namespace")),
						Schema.NullOr(Schema.String),
					),
				},
			}),
		},
	});
})();

export type CollectionMembersAggregateResult = Recipe.Success<
	typeof collectionMembersAggregateRecipe
>;

/** How many members' pictures make up a collection's cover. */
export const COLLECTION_COVER_IMAGES = 4;

/** The pictures of each collection's first members that have one. */
export const collectionCoversRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			collectionIds: {
				type: "array",
				validation: { required: true },
				description: "Collections to show covers for",
				label: kernelMessage("recipe.parameter.collection"),
				items: {
					type: "string",
					description: "Collection",
					validation: { required: true },
					label: kernelMessage("recipe.parameter.value"),
				},
			},
		},
	});

	const collection = table("entity", "coveredCollection");
	const membership = table("relationship", "coverMembership");
	const member = table("entity", "coverMember");
	const image = coalesce(
		jsonPath(column(member, "providerAssetPreview"), "first"),
		jsonPath(column(member, "properties"), "images", 0),
	);
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ collections }) =>
			Result.succeed(new Map(collections.items.map(({ id, members }) => [id, members.items]))),
		queries: {
			collections: selectedRows(collection, {
				limit: 100,
				orderBy: [ascending(column(collection, "id"))],
				selection: { id: selectedField(column(collection, "id"), Schema.String) },
				where: and(
					entitySchemaPredicate(collection, "collection", { kind: "kernel" }),
					inArray(column(collection, "id"), recipeParameters.list("collectionIds")),
				),
				include: {
					members: selectedInclude(membership, {
						limit: COLLECTION_COVER_IMAGES,
						joins: [
							join("inner", member, eq(column(membership, "sourceEntityId"), column(member, "id"))),
						],
						where: and(
							isNotNull(image),
							collectionMembershipPredicate(membership, { collection: column(collection, "id") }),
						),
						selection: {
							image: selectedField(image, AssetLocator),
							id: selectedField(column(membership, "id"), Schema.String),
						},
						orderBy: [
							ascending(castNumber(jsonPath(column(membership, "properties"), "rank"))),
							ascending(column(membership, "id")),
						],
					}),
				},
			}),
		},
	});
})();

export type CollectionCover = { readonly id: string; readonly image: AssetLocator };

export const collectionPluginPagesRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			pluginIds: {
				type: "array",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.plugins"),
				items: {
					type: "string",
					validation: { required: true },
					description: "Query argument value",
					label: kernelMessage("recipe.parameter.value"),
				},
			},
		},
	});

	const plugin = table("plugin", "collectionPagesPlugin");
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ plugins }) =>
			Result.succeed(
				plugins.items.map((item) => ({
					...item,
					pages: Object.fromEntries(
						Object.entries(item.pages).map(([slug, page]) => [
							slug,
							{ ...page, label: stampNamespace(item.pluginId, page.label) },
						]),
					),
				})),
			),
		queries: {
			plugins: selectedRows(plugin, {
				limit: 100,
				orderBy: [ascending(column(plugin, "packageId")), ascending(column(plugin, "id"))],
				where: and(
					inArray(column(plugin, "id"), recipeParameters.list("pluginIds")),
					eq(column(plugin, "status"), literal("active")),
					isNotNull(column(plugin, "clientCollectionPages")),
				),
				selection: {
					pluginId: selectedField(column(plugin, "id"), PluginId),
					packageId: selectedField(column(plugin, "packageId"), PluginPackageId),
					pages: selectedField(
						column(plugin, "clientCollectionPages"),
						PluginClientCollectionPages,
					),
				},
			}),
		},
	});
})();

export type CollectionPluginPagesResult = Recipe.Success<typeof collectionPluginPagesRecipe>;

export const collectionPageLinks = (
	collectionId: string,
	groups: CollectionMembersAggregateResult,
	plugins: CollectionPluginPagesResult,
) =>
	plugins.flatMap((plugin) =>
		Object.values(plugin.pages).flatMap((page) =>
			groups.items.some(
				(group) =>
					group.ownerPluginId === plugin.pluginId &&
					page.entitySchemaSlugs.includes(group.entitySchemaSlug),
			)
				? [
						{
							icon: page.icon,
							label: page.label,
							packageId: plugin.packageId,
							path: collectionPagePath(page.route, collectionId),
						},
					]
				: [],
		),
	);

export const collectionArguments = (collectionId: string) => ({
	collectionId,
	source: encodeEntitySourceReference({
		kind: "collection",
		collectionId: EntityId.make(collectionId),
	}),
});
