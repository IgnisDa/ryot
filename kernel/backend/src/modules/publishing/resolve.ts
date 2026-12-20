import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import {
	calendarBuckets,
	parseReportingSearch,
	reportingRangeChoices,
	resolveReportingSelection,
} from "@ryot-io/contract/modules/analytics/reporting";
import { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import {
	type SavedViewReference,
	savedViewReferenceKey,
} from "@ryot-io/contract/modules/plugins/references";
import {
	entryFields,
	itemFields,
	MAX_LIST_ITEMS,
	type PageDraft,
	type PageSection,
	type PublishedChart,
	type PublishedColumn,
	type PublishedSection,
	type PublishedText,
	type PublishedUnit,
	type PublishedValue,
	type SectionPreview,
	type ShareField,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { RyotQLResult } from "@ryot-io/contract/modules/ryotql/language";
import type { ExecutionRequest, ExecutionSource } from "@ryot-io/contract/modules/ryotql/request";
import { EntityBrowserSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import type { AuthorizationContext } from "@ryot-io/contract/oauth";
import { EntitlementRequired } from "@ryot-io/contract/schema/entitlement";
import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { resolveWeekStart } from "@ryot-io/contract/schema/user-preferences";
import {
	type DisplayText,
	isMessage,
	messageNamespaces,
	stampNamespace,
} from "@ryot-io/i18n/message";
import { kernelLocales } from "@ryot-io/kernel-messages/catalog";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	collectionArguments,
	collectionControlFields,
	collectionHeaderRecipe,
	collectionMembersAggregateRecipe,
	collectionOrderRecipe,
} from "@ryot-io/ryotql-recipes/collections";
import { membershipFieldPrefix } from "@ryot-io/ryotql-recipes/controls";
import {
	decodePublishedPart,
	publishedLinksRecipe,
	publishedSubjectsRecipe,
	publishedValuesRecipe,
	publishedViewRecipe,
} from "@ryot-io/ryotql-recipes/publishing";
import { decodeSavedViewIds } from "@ryot-io/ryotql-recipes/saved-views";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { sql } from "drizzle-orm";
import {
	Array as Arr,
	Context,
	DateTime,
	Effect,
	Layer,
	Option,
	Order,
	type Result,
	Schema,
} from "effect";

import { makeEntryProjection } from "#modules/applications/publishing";
import { DefinitionCatalog, type UserCatalog } from "#modules/definitions/catalog";
import { RyotQLService } from "#modules/ryotql/service";
import { DatabaseSession } from "#platform/db/session";
import { MessageRegistry } from "#platform/messages";

import { asSharingError, sharingError } from "./errors";
import {
	collectionFieldId,
	definitionHash,
	filterFieldKeys,
	isFilled,
	type OfferedField,
	offeredFields,
	partFieldId,
	type PublishedNumbers,
	publishedValue,
	schemaKey,
	sortFieldKey,
} from "./fields";

/** An image in the owner's library, or the inline data of a tracker photo. */
export type SourceImage = string | AssetLocator;

export type ResolvedSection = SectionContent & { readonly preview: SectionPreview };

/** Whose library a page reads. Background refreshes have no credential. */
export type Viewer = {
	readonly user: CurrentUserValue;
	readonly auth: undefined | AuthorizationContext;
};

type Options = { readonly describe: boolean };

type Member = {
	readonly id: string;
	readonly membershipId: null | string;
	readonly properties: Readonly<Record<string, unknown>>;
};
type Column = Omit<PublishedColumn, "label" | "choices"> & {
	readonly label: DisplayText;
	readonly choices?: ReadonlyMap<string, DisplayText>;
};

type Subject = {
	readonly id: string;
	readonly name: string;
	readonly schema: string;
	readonly coverRule: null | string;
	readonly image: null | AssetLocator;
};

/** A field the owner added to a collection. */
type MemberField = {
	readonly id: string;
	readonly hash: string;
	readonly property: string;
	readonly label: DisplayText;
	readonly type: PublishedColumn["type"];
	readonly choices: ReadonlyMap<string, DisplayText>;
};

type ResolvedRow = {
	readonly name: string;
	readonly subject: string;
	readonly part: null | string;
	readonly image: null | SourceImage;
	readonly membershipId: null | string;
	readonly values: Readonly<Record<string, PublishedValue>>;
};

type Draft = {
	readonly memberOnly?: boolean;
	readonly columns: readonly Column[];
	readonly rows: readonly ResolvedRow[];
	readonly kind: PublishedSection["kind"];
	readonly chart?: PublishedSection["chart"];
	readonly period?: PublishedSection["period"];
	readonly rule: Readonly<Record<string, string>>;
	readonly preview: Partial<Omit<SectionPreview, "id">>;
};

type SectionContent = {
	readonly digest: string;
	readonly source: PageSection;
	readonly memberOnly: boolean;
	readonly rows: readonly ResolvedRow[];
	readonly kind: PublishedSection["kind"];
	readonly columns: PublishedSection["columns"];
	/** The definitions behind everything the section reveals, by identity. */
	readonly rule: Readonly<Record<string, string>>;
	readonly chart: undefined | PublishedSection["chart"];
	readonly period: undefined | PublishedSection["period"];
};

const BATCH = 100;
/** What a thing is comes before what its owner thinks of it. */
const aboutItemsFirst = Order.mapInput(
	Order.Boolean,
	({ about }: OfferedField) => about === "owner",
);

const missing = { state: "missing" } as const;
const locked = { state: "pro" } as const;
const locator = Schema.decodeUnknownOption(AssetLocator);

const coverFields = [
	{
		about: "item",
		included: true,
		id: itemFields.cover,
		label: kernelMessage("publishing.field.cover"),
	},
	{
		about: "owner",
		included: false,
		id: itemFields.photo,
		label: kernelMessage("publishing.field.photo"),
	},
] as const;

/** A choice that needs Pro leaves its section empty, so the rest of the page can still be read. */
const unlessLocked = <Success, Failure, Requirements, Locked>(
	effect: Effect.Effect<Success, Failure, Requirements>,
	orElse: Locked,
) =>
	Effect.catchIf(
		effect,
		(error) => error instanceof EntitlementRequired,
		() => Effect.succeed(orElse),
	);

/** Photos in the owner's storage are their own; everything else is artwork of the item. */
const imageField = (image: AssetLocator) =>
	image.type === "remote" ? itemFields.cover : itemFields.photo;

const isOwnWords = ({ kind }: PageSection) =>
	kind === "text" || kind === "photo" || kind === "link";

const emptyKind = ({ kind }: PageSection): PublishedSection["kind"] =>
	kind === "numbers" ? "totals" : kind;

const photoRow = (image: AssetLocator): ResolvedRow => ({
	image,
	name: "",
	part: null,
	values: {},
	subject: "",
	membershipId: null,
});

/** What a period argument covers now. All time covers no particular dates. */
const reportedSelection = (range: unknown, { preferences }: CurrentUserValue, now: number) => {
	const known = reportingRangeChoices.find(({ value }) => value === range);
	return known
		? resolveReportingSelection(parseReportingSearch(`range=${known.value}`), {
				now,
				timeZone: preferences.reportingTimeZone,
				weekStart: resolveWeekStart(preferences),
			})
		: null;
};
type Point = { readonly at: string; readonly value: number };

type ReportedSelection = ReturnType<typeof reportedSelection>;
/** Adds the parts of a period in which nothing was recorded, so a chart keeps its scale. */
const everyBucket = (
	points: readonly Point[],
	selection: ReportedSelection,
	mark: PublishedChart["mark"],
	timeZone: TimeZone,
) =>
	selection
		? calendarBuckets(points, {
				timeZone,
				at: ({ at }) => at,
				period: selection.current,
				grouping: selection.grouping,
				weekStart: selection.weekStart,
			}).map(({ date, points: [point] }) => ({
				at: date,
				value: point?.value ?? (mark === "bar" ? 0 : null),
			}))
		: points;

/**
 * One row of totals, or one row for each date of a series. Totals of nothing are left out, so a page
 * never lists what its owner does not track.
 */
const numberRows = Effect.fnUntraced(function* (
	numbers: PublishedNumbers,
	data: Readonly<Record<string, RyotQLResult>>,
	user: CurrentUserValue,
	selection: ReportedSelection,
	stamp: (key: string) => DisplayText,
	measured: { readonly label: DisplayText; readonly unit: undefined | PublishedUnit },
) {
	if (numbers.kind === "totals") {
		const values = numbers.measures.flatMap(({ key, output }) => {
			const result = data[output];
			const value = result?.type === "aggregate" ? Number(result.items[0]?.[key] ?? 0) : Number.NaN;
			return Number.isFinite(value) && value !== 0 ? [[`${output}.${key}`, value] as const] : [];
		});
		const recorded = new Map(values);
		const total = ({ key, unit, label, output }: (typeof numbers.measures)[number]): Column => ({
			type: "number",
			id: `${output}.${key}`,
			label: stamp(label.key),
			...(unit ? { unit } : {}),
		});
		return {
			rows: values.length > 0 ? [Object.fromEntries(values)] : [],
			columns: numbers.measures
				.filter(({ key, output }) => recorded.has(`${output}.${key}`))
				.map(total),
		};
	}
	const result = data[numbers.output];
	if (result?.type !== "aggregate") {
		return yield* sharingError("unavailable");
	}
	if (result.pageInfo?.hasMore) {
		return yield* sharingError("large");
	}
	const rows = result.items.flatMap((point) => {
		const at = point[numbers.category];
		const value = point[numbers.measure];
		if (typeof at !== "string" || typeof value !== "number" || !Number.isFinite(Date.parse(at))) {
			return [];
		}
		return [{ value, at: localDateOf(at, user.preferences.reportingTimeZone) }];
	});
	return {
		rows: rows.some(({ value }) => value !== 0)
			? everyBucket(rows, selection, numbers.mark, user.preferences.reportingTimeZone)
			: [],
		columns: [
			{ id: "at", type: "date", label: kernelMessage("publishing.field.date") },
			{
				id: "value",
				type: "number",
				label: measured.label,
				...(measured.unit ? { unit: measured.unit } : {}),
			},
		] satisfies readonly Column[],
	};
});

/** The declarations a list's filter and order depend on. */
const controlRule = (
	definitions: UserCatalog,
	schemas: ReadonlySet<string>,
	{ sort, filter }: Extract<PageSection, { kind: "list" }>,
) => {
	const keys = new Set([...filterFieldKeys(filter), sortFieldKey(sort)]);
	return Object.fromEntries(
		definitions.entitySchemas
			.filter((schema) => schema.isEffective && schemas.has(schemaKey(schema)))
			.flatMap((schema) =>
				(schema.browse?.fields ?? [])
					.filter(({ key }) => keys.has(key) || keys.has(`${key}:${schema.pluginId}`))
					.map((field) => [`control:${schemaKey(schema)}/${field.key}`, definitionHash(field)]),
			),
	);
};

const columnTexts = ({ label, choices }: Column) => [label, ...(choices?.values() ?? [])];

const publishColumns = (
	{ rows, columns }: Draft,
	localize: (text: DisplayText) => PublishedText,
): PublishedSection["columns"] =>
	columns.map(({ label, choices, ...column }) => {
		const used = new Set(rows.flatMap(({ values }) => values[column.id] ?? []));
		return {
			...column,
			label: localize(label),
			...(choices
				? {
						choices: Object.fromEntries(
							[...choices].flatMap(([value, text]) =>
								used.has(value) ? [[value, localize(text)]] : [],
							),
						),
					}
				: {}),
		};
	});

export class PageResolver extends Context.Service<PageResolver>()(
	"@ryot-io/kernel-backend/modules/publishing/resolve/PageResolver",
	{
		make: Effect.gen(function* () {
			const db = yield* DatabaseSession;
			const catalog = yield* DefinitionCatalog;
			const queries = yield* RyotQLService;
			const entries = yield* makeEntryProjection;
			const messages = yield* MessageRegistry;

			const execute = ({ user, auth }: Viewer, request: ExecutionRequest) =>
				auth
					? queries.execute(user, request, auth, true)
					: queries.executeForPluginAudience(user, request, { accessClass: "standard" }, true);

			const run = <Success>(
				viewer: Viewer,
				recipe: {
					readonly document: RyotQLDocument;
					readonly decode: (response: unknown) => Result.Result<Success, unknown>;
				},
				request: Omit<ExecutionRequest, "source"> = {},
			) =>
				Effect.flatMap(
					execute(viewer, { ...request, source: { kind: "inline", document: recipe.document } }),
					(response) => Effect.fromResult(recipe.decode(response)),
				);

			/** The filters and orders a list offers. Background refreshes never need them. */
			const controls = Effect.fnUntraced(function* (
				{ user, auth }: Viewer,
				source: ExecutionSource,
				argumentsValue?: ExecutionRequest["arguments"],
			) {
				if (!auth) {
					return { sorts: [], filters: [] };
				}
				const { sort, filter } = yield* queries.describe(
					user,
					source,
					"kernel",
					auth,
					argumentsValue,
				);
				return { sorts: sort, filters: filter };
			});

			/** The covers each installed plugin declares, by plugin. */
			const coverDeclarations = Effect.fnUntraced(function* (library: UserCatalog) {
				const ready = library.plugins.filter(
					(plugin) => plugin.isDefinitionEffective && plugin.health === "ready",
				);
				const revisionOf = yield* catalog.revisions(ready.map((plugin) => plugin.activeRevisionId));
				return new Map(
					ready.map((plugin) => [
						plugin.pluginId,
						{ plugin, sections: revisionOf(plugin.activeRevisionId).sections },
					]),
				);
			});

			const library = Effect.fnUntraced(function* (viewer: Viewer) {
				const definitions = yield* catalog.forUser(viewer.user.id);
				return { definitions, plugins: yield* coverDeclarations(definitions) };
			});
			type Library = Effect.Success<ReturnType<typeof library>>;

			/** Identity, restriction and cover of every listed item, in the given order. */
			const readSubjects = Effect.fnUntraced(function* (
				viewer: Viewer,
				{ plugins }: Library,
				ids: readonly string[],
			) {
				const found = new Map<string, Subject>();
				for (const batch of Arr.chunksOf([...new Set(ids)], BATCH)) {
					for (const row of yield* run(viewer, publishedSubjectsRecipe(batch))) {
						if (row.restriction !== null) {
							continue;
						}
						const { presentation } = row;
						const entity =
							presentation?.scope === "entity"
								? plugins.get(presentation.pluginId)?.sections.client?.entities?.[
										presentation.schemaSlug
									]?.presentation
								: undefined;
						const cover = entity?.publishing?.image;
						found.set(row.id, {
							id: row.id,
							name: row.name,
							schema: schemaKey({ slug: row.schemaSlug, pluginId: row.pluginId }),
							image:
								cover === undefined ? null : Option.getOrNull(locator(presentation?.data[cover])),
							coverRule:
								cover === undefined
									? null
									: definitionHash(entity?.entity.filter((field) => field.key === cover)),
						});
					}
				}
				return ids.flatMap((id) => found.get(id) ?? []);
			});

			/** Reads the wanted fields of a batch of items of one entity schema. */
			const readFields = Effect.fnUntraced(function* (
				viewer: Viewer,
				ids: readonly string[],
				schema: string,
				fields: readonly OfferedField[],
			) {
				const values = new Map<string, Record<string, PublishedValue>>(ids.map((id) => [id, {}]));
				const declared = fields.flatMap((field) => {
					const declaration = field.declarations.get(schema);
					return declaration ? [{ field, declaration }] : [];
				});
				const expressions = declared.flatMap(({ field, declaration }) =>
					declaration.kind === "value" ? [{ field, expression: declaration.expression }] : [],
				);
				if (expressions.length > 0) {
					const rows = yield* run(
						viewer,
						publishedValuesRecipe(
							ids,
							expressions.map(({ expression }) => expression),
						),
					);
					for (const row of rows) {
						const target = typeof row.id === "string" ? values.get(row.id) : undefined;
						for (const [index, { field }] of expressions.entries()) {
							const value = publishedValue(row.values[index], field.type);
							if (target && value !== null) {
								target[field.id] = value;
							}
						}
					}
				}
				for (const { field, declaration } of declared) {
					if (declaration.kind !== "relationship") {
						continue;
					}
					const { items } = yield* readAllPages((after) =>
						run(viewer, publishedLinksRecipe(ids, declaration), {
							pages: { links: after === undefined ? {} : { after } },
						}),
					);
					for (const [id, links] of Map.groupBy(items, (link) => link.id)) {
						const target = values.get(id);
						if (target) {
							target[field.id] = links.map(({ name }) => name);
						}
					}
				}
				return values;
			});

			/**
			 * Turns item IDs into rows holding only what the section includes. For the owner's own
			 * preview it also samples every field that could be included.
			 */
			const readItems = Effect.fnUntraced(function* (
				viewer: Viewer,
				current: Library,
				source: Extract<PageSection, { kind: "list" | "item" }>,
				members: readonly Member[],
				own: readonly MemberField[],
				{ describe }: Options,
			) {
				const subjects = yield* readSubjects(
					viewer,
					current,
					members.map(({ id }) => id),
				);
				const include = new Set(source.include);
				const listed = new Set(subjects.map(({ schema }) => schema));
				const schemas = current.definitions.entitySchemas.filter((schema) =>
					listed.has(schemaKey(schema)),
				);
				const offered = Arr.sort(offeredFields(schemas).values(), aboutItemsFirst);
				const included = offered.filter(({ id }) => include.has(id));
				const filled = new Set<string>();
				const values = new Map<string, Record<string, PublishedValue>>();
				for (const [index, batch] of Arr.chunksOf(subjects, BATCH).entries()) {
					const wanted = describe && index === 0 ? offered : included;
					for (const [schema, items] of Map.groupBy(batch, (subject) => subject.schema)) {
						const ids = items.map(({ id }) => id);
						for (const [id, row] of yield* readFields(viewer, ids, schema, wanted)) {
							for (const [field, value] of Object.entries(row)) {
								if (isFilled(value)) {
									filled.add(field);
								}
								if (!include.has(field)) {
									delete row[field];
								}
							}
							values.set(id, row);
						}
					}
				}
				const memberOf = new Map(members.map((member) => [member.id, member]));
				const rows = subjects.map((subject): ResolvedRow => {
					const row = values.get(subject.id) ?? {};
					const member = memberOf.get(subject.id);
					for (const field of own) {
						const value = publishedValue(member?.properties[field.property], field.type);
						if (isFilled(value)) {
							filled.add(field.id);
						}
						if (value !== null && include.has(field.id)) {
							row[field.id] = value;
						}
					}
					if (subject.image) {
						filled.add(imageField(subject.image));
					}
					return {
						part: null,
						values: row,
						name: subject.name,
						subject: subject.id,
						membershipId: member?.membershipId ?? null,
						image: subject.image && include.has(imageField(subject.image)) ? subject.image : null,
					};
				});
				const fields: readonly ShareField[] = [
					...coverFields.map(({ id, about, label, included: starts }) => ({
						id,
						about,
						label,
						included: starts,
						filled: filled.has(id),
					})),
					...offered.map(({ id, about, label, included: starts }) => ({
						id,
						about,
						label,
						included: starts,
						filled: filled.has(id) || include.has(id),
					})),
					...own.map(({ id, label }) => ({
						id,
						label,
						included: false,
						filled: filled.has(id),
						about: "owner" as const,
					})),
				];
				const shown = own.filter(({ id }) => include.has(id));
				const covers = include.has(itemFields.cover) || include.has(itemFields.photo);
				const column = ({
					id,
					type,
					label,
					choices,
				}: Pick<OfferedField, "id" | "type" | "label" | "choices">): Column => ({
					id,
					type,
					label,
					...(type === "rating" ? { scale: viewer.user.preferences.ratingScale } : {}),
					...(choices.size > 0 ? { choices } : {}),
				});
				return {
					rows,
					fields,
					schemas,
					subjects,
					columns: [...included, ...shown].map(column),
					rule: Object.fromEntries([
						...included.flatMap((field) =>
							[...field.declarations].map(
								([schema, declaration]) =>
									[`field:${schema}/${declaration.key}`, definitionHash(declaration)] as const,
							),
						),
						...shown.map((field) => [`field:${field.id}`, field.hash] as const),
						...(covers
							? subjects.flatMap(({ schema, coverRule }) =>
									coverRule === null ? [] : [[`cover:${schema}`, coverRule] as const],
								)
							: []),
					]),
				};
			});

			const collectionMembers = Effect.fnUntraced(function* (
				viewer: Viewer,
				{ definitions }: Library,
				source: Extract<PageSection, { kind: "list" }>,
				collectionId: string,
				{ describe }: Options,
			) {
				const header = yield* run(viewer, collectionHeaderRecipe, { arguments: { collectionId } });
				if (!header) {
					return null;
				}
				const argumentsValue = collectionArguments(collectionId);
				const groups = yield* run(viewer, collectionMembersAggregateRecipe, {
					arguments: argumentsValue,
				});
				const schemas = new Set(
					groups.items.map((group) =>
						schemaKey({ slug: group.entitySchemaSlug, pluginId: group.ownerPluginId }),
					),
				);
				const recipe = collectionOrderRecipe({
					fields: {
						groups,
						membershipPropertiesSchema: header.membershipPropertiesSchema,
						schemas: definitions.entitySchemas.filter(
							(schema) => schema.isEffective && schemas.has(schemaKey(schema)),
						),
					},
				});
				const own = collectionControlFields(header.membershipPropertiesSchema).map(
					(field): MemberField => {
						const property = field.key.slice(membershipFieldPrefix.length);
						return {
							property,
							type: field.type,
							label: field.label,
							id: collectionFieldId(collectionId, property),
							hash: definitionHash([field.type, field.label, "choices" in field && field.choices]),
							choices: new Map(
								"choices" in field
									? field.choices.map(({ value, label }) => [value, label] as const)
									: [],
							),
						};
					},
				);
				const keys = new Set([...filterFieldKeys(source.filter), sortFieldKey(source.sort)]);
				const page = yield* unlessLocked(
					readAllPages(
						(after) =>
							run(viewer, recipe, {
								arguments: argumentsValue,
								...(source.sort === undefined ? {} : { sort: source.sort }),
								...(source.filter === undefined ? {} : { filter: source.filter }),
								pages: { ordered: after === undefined ? {} : { after } },
							}),
						{ maxItems: source.limit ?? MAX_LIST_ITEMS },
					),
					null,
				);
				return {
					own,
					name: header.name,
					locked: page === null,
					truncated: page?.hasMore === true && source.limit === undefined,
					members: (page?.items ?? []).map(({ entityId, properties, membershipId }) => ({
						properties,
						id: entityId,
						membershipId,
					})),
					rule: {
						...controlRule(definitions, schemas, source),
						...Object.fromEntries(
							own
								.filter(({ property }) => keys.has(`${membershipFieldPrefix}${property}`))
								.map(({ id, hash }) => [`control:${id}`, hash]),
						),
					},
					...(describe
						? yield* controls(viewer, { kind: "inline", document: recipe.document }, argumentsValue)
						: { sorts: [], filters: [] }),
				};
			});

			const viewMembers = Effect.fnUntraced(function* (
				viewer: Viewer,
				{ definitions }: Library,
				source: Extract<PageSection, { kind: "list" }>,
				reference: SavedViewReference,
				{ describe }: Options,
			) {
				const view = yield* run(viewer, publishedViewRecipe(reference));
				if (!view) {
					return null;
				}
				const { name, icon: _icon, reference: _reference, ...listing } = view;
				const settings = Schema.decodeUnknownOption(EntityBrowserSavedViewSettings)(
					listing.settings,
				);
				if (Option.isNone(settings)) {
					return null;
				}
				const query = settings.value.sourceName;
				const ids: ExecutionSource = { query, reference, result: "ids", kind: "savedView" };
				const page = yield* unlessLocked(
					readAllPages(
						(after) =>
							Effect.flatMap(
								execute(viewer, {
									source: ids,
									...(source.sort === undefined ? {} : { sort: source.sort }),
									...(source.filter === undefined ? {} : { filter: source.filter }),
									pages: { [query]: after === undefined ? {} : { after } },
								}),
								(response) => Effect.fromResult(decodeSavedViewIds(query)(response)),
							),
						{ maxItems: source.limit ?? MAX_LIST_ITEMS },
					),
					null,
				);
				return {
					name,
					own: [],
					locked: page === null,
					truncated: page?.hasMore === true && source.limit === undefined,
					members: (page?.items ?? []).map((id) => ({ id, properties: {}, membershipId: null })),
					rule: {
						[`view:${savedViewReferenceKey(reference)}`]: definitionHash(listing),
						...controlRule(definitions, new Set(definitions.entitySchemas.map(schemaKey)), source),
					},
					...(describe ? yield* controls(viewer, ids) : { sorts: [], filters: [] }),
				};
			});

			const resolveList = Effect.fnUntraced(function* (
				viewer: Viewer,
				current: Library,
				source: Extract<PageSection, { kind: "list" }>,
				options: Options,
			) {
				const list =
					source.source.kind === "collection"
						? yield* collectionMembers(viewer, current, source, source.source.id, options)
						: yield* viewMembers(viewer, current, source, source.source.reference, options);
				if (!list) {
					return null;
				}
				const items = yield* readItems(viewer, current, source, list.members, list.own, options);
				return {
					kind: "list",
					rows: items.rows,
					columns: items.columns,
					rule: { ...list.rule, ...items.rule },
					memberOnly: source.source.kind === "collection",
					preview: {
						name: list.name,
						sorts: list.sorts,
						fields: items.fields,
						filters: list.filters,
						...(list.locked ? locked : {}),
						truncated: list.truncated,
						excluded: list.members.length - items.rows.length,
					},
				} satisfies Draft;
			});

			/** Related items in their own order, such as the exercises of a routine. */
			const readParts = Effect.fnUntraced(function* (
				viewer: Viewer,
				current: Library,
				subject: Subject,
				source: Extract<PageSection, { kind: "item" }>,
				{ describe }: Options,
			) {
				const include = new Set(source.include);
				const parts = [];
				for (const { plugin, sections } of current.plugins.values()) {
					for (const [query, definition] of Object.entries(sections.queries ?? {})) {
						if (definition.kind !== "document" || definition.publishing?.kind !== "part") {
							continue;
						}
						const part = definition.publishing;
						const id = partFieldId(plugin, query);
						const applies = part.entitySchemaSlugs.some(
							(slug) => schemaKey({ slug, pluginId: plugin.pluginId }) === subject.schema,
						);
						if (!applies || !plugin.isExecutable || (!describe && !include.has(id))) {
							continue;
						}
						const { items } = yield* readAllPages((after) =>
							Effect.flatMap(
								queries.executeForPluginAudience(
									viewer.user,
									{
										arguments: { [part.parameter]: subject.id },
										pages: { [part.output]: after === undefined ? {} : { after } },
										source: {
											query,
											kind: "plugin",
											scope: plugin.scope,
											packageId: plugin.packageId,
										},
									},
									viewer.auth ?? { accessClass: "standard" },
									true,
								),
								(response) => Effect.fromResult(decodePublishedPart(response.data[part.output])),
							),
						);
						const related = yield* readSubjects(
							viewer,
							current,
							items.map((item) => item.id),
						);
						const label = stampNamespace(plugin.pluginId, part.label);
						parts.push({
							id,
							label,
							about: part.about,
							filled: related.length > 0,
							hash: definitionHash([part, definition.document]),
							included: part.about === "item" && part.included === true,
							rows: related.map((item): ResolvedRow => ({
								part: id,
								values: {},
								name: item.name,
								subject: item.id,
								membershipId: null,
								image: item.image && include.has(imageField(item.image)) ? item.image : null,
							})),
						});
					}
				}
				return parts;
			});

			const resolveItem = Effect.fnUntraced(function* (
				viewer: Viewer,
				current: Library,
				source: Extract<PageSection, { kind: "item" }>,
				options: Options,
			) {
				const items = yield* readItems(
					viewer,
					current,
					source,
					[{ properties: {}, membershipId: null, id: source.entityId }],
					[],
					options,
				);
				const [subject] = items.subjects;
				if (!subject) {
					return null;
				}
				const include = new Set(source.include);
				const parts = yield* readParts(viewer, current, subject, source, options);
				const shown = parts.filter(({ id }) => include.has(id));
				return {
					kind: "item",
					rows: [...items.rows, ...shown.flatMap(({ rows }) => rows)],
					rule: {
						...items.rule,
						...Object.fromEntries(shown.map(({ id, hash }) => [`field:${id}`, hash])),
					},
					columns: [
						...items.columns,
						...shown.map(({ id, label }): Column => ({ id, label, type: "text-list" })),
					],
					preview: {
						name: subject.name,
						fields: [
							...items.fields,
							...parts.map(({ id, about, label, filled, included }) => ({
								id,
								about,
								label,
								filled,
								included,
							})),
						],
					},
				} satisfies Draft;
			});

			const resolveEntry = Effect.fnUntraced(function* (
				{ user }: Viewer,
				source: Extract<PageSection, { kind: "entry" }>,
			) {
				const entry = yield* entries.read(user.id, source.entryId);
				if (!entry) {
					return null;
				}
				const include = new Set(source.include);
				const shown = entry.fields.filter(({ id }) => include.has(id));
				const photos = [];
				for (const { id, photoIds } of shown) {
					for (const photoId of photoIds ?? []) {
						const image = yield* entries.photo(user.id, source.entryId, photoId);
						if (image === null) {
							return null;
						}
						photos.push({
							image,
							name: "",
							part: id,
							values: {},
							subject: photoId,
							membershipId: null,
						});
					}
				}
				return {
					kind: "entry",
					rule: Object.fromEntries(
						shown.map(({ id, type, label, choices, maximum }) => [
							`field:${id}`,
							definitionHash([type, label, choices, maximum]),
						]),
					),
					columns: shown.map(({ id, type, label, choices, maximum }): Column => ({
						id,
						type,
						label,
						...(maximum === undefined ? {} : { maximum }),
						...(choices === undefined ? {} : { choices: new Map(Object.entries(choices)) }),
					})),
					preview: {
						name: entry.title,
						fields: entry.fields.map(({ id, label, value, photoIds }) => ({
							id,
							label,
							included: id === entryFields.name,
							filled: value !== null || (photoIds?.length ?? 0) > 0,
							about: id === entryFields.name ? ("item" as const) : ("owner" as const),
						})),
					},
					rows:
						shown.length === 0
							? []
							: [
									{
										name: "",
										part: null,
										image: null,
										membershipId: null,
										subject: source.entryId,
										values: Object.fromEntries(
											shown.flatMap(({ id, value }) => (value === null ? [] : [[id, value]])),
										),
									},
									...photos,
								],
				} satisfies Draft;
			});

			const resolveNumbers = Effect.fnUntraced(function* (
				viewer: Viewer,
				current: Library,
				source: Extract<PageSection, { kind: "numbers" }>,
			) {
				const { query, ...reference } = source.query;
				const declared = yield* catalog.declaredQuery(viewer.user.id, reference, query);
				const definition =
					declared && current.plugins.get(declared.pluginId)?.sections.queries?.[query];
				if (
					declared?.query.kind !== "document" ||
					definition?.kind !== "document" ||
					!definition.publishing ||
					definition.publishing.kind === "part"
				) {
					return null;
				}
				const numbers = definition.publishing;
				const offered = Object.entries(numbers.offered ?? {});
				const picked = numbers.item && source.arguments[numbers.item.parameter];
				const known = offered.every(([key, { choices }]) =>
					choices.some(({ value }) => value === source.arguments[key]),
				);
				const expected = offered.length + (numbers.item ? 1 : 0);
				if (
					!known ||
					Object.keys(source.arguments).length !== expected ||
					(numbers.item && typeof picked !== "string")
				) {
					return null;
				}
				const stamp = (key: string) => stampNamespace(declared.pluginId, { key });
				let name: DisplayText = stampNamespace(declared.pluginId, numbers.label);
				if (typeof picked === "string") {
					const [subject] = yield* readSubjects(viewer, current, [picked]);
					if (!subject) {
						return null;
					}
					name = subject.name;
				}
				const argumentsValue = { ...numbers.fixed, ...source.arguments };
				const measure = offered
					.filter(([, { measured }]) => measured)
					.flatMap(([key, { choices }]) =>
						choices.filter(({ value }) => value === argumentsValue[key]),
					)[0];
				const selection = reportedSelection(
					argumentsValue["range"],
					viewer.user,
					DateTime.toEpochMillis(yield* DateTime.now),
				);
				const response = yield* unlessLocked(
					queries.executeForPluginAudience(
						viewer.user,
						{
							source: { ...source.query, kind: "plugin" },
							arguments: {
								...argumentsValue,
								...(numbers.item
									? {
											[numbers.item.parameter]:
												declared.query.document.parameters?.fields[numbers.item.parameter]?.type ===
												"array"
													? [picked ?? null]
													: (picked ?? null),
										}
									: {}),
							},
						},
						viewer.auth ?? { accessClass: "standard" },
						true,
					),
					null,
				);
				const base = { name: "", part: null, image: null, membershipId: null };
				const content = response
					? yield* numberRows(numbers, response.data, viewer.user, selection, stamp, {
							label: measure ? stamp(measure.label.key) : name,
							unit: measure?.unit ?? (numbers.kind === "series" ? numbers.unit : undefined),
						})
					: { rows: [], columns: [] };
				return {
					rows: content.rows.map((values, index) => ({ ...base, values, subject: String(index) })),
					...(numbers.kind === "series"
						? { chart: { mark: numbers.mark, grouping: selection?.grouping ?? "day" } }
						: {}),
					...(selection?.current
						? {
								period: {
									endDate: selection.current.endDate,
									startDate: selection.current.startDate,
								},
							}
						: {}),
					kind: numbers.kind,
					columns: content.columns,
					rule: {
						[`query:${stableStringify(source.query)}`]: definitionHash([
							numbers,
							definition.document,
						]),
					},
					preview: {
						name,
						...(response ? {} : locked),
						arguments: offered.map(([key, { label, choices }]) => ({
							key,
							label: stampNamespace(declared.pluginId, label),
							choices: choices.map((choice) => ({
								value: choice.value,
								label: stampNamespace(declared.pluginId, choice.label),
							})),
						})),
					},
				} satisfies Draft;
			});

			const resolveSource = (
				viewer: Viewer,
				current: Library,
				source: PageSection,
				options: Options,
			): Effect.Effect<null | Draft, unknown> => {
				switch (source.kind) {
					case "list":
						return resolveList(viewer, current, source, options);
					case "item":
						return resolveItem(viewer, current, source, options);
					case "link":
					case "text":
					case "photo":
						return Effect.succeed({
							rule: {},
							columns: [],
							preview: {},
							kind: source.kind,
							rows: source.kind === "photo" ? [photoRow(source.image)] : [],
						});
					case "entry":
						return resolveEntry(viewer, source);
					case "numbers":
						break;
				}
				return resolveNumbers(viewer, current, source);
			};

			/** Renders plugin and kernel labels for every language a visitor may read. */
			const localizer = Effect.fnUntraced(function* (texts: readonly DisplayText[]) {
				const namespaces = new Set(
					texts.flatMap((text) => (isMessage(text) ? [...messageNamespaces(text)] : [])),
				);
				const renderers =
					namespaces.size === 0
						? []
						: yield* Effect.forEach(kernelLocales, (locale) =>
								Effect.map(
									messages.renderer(locale, namespaces),
									({ render }) => [locale, render] as const,
								),
							);
				return (text: DisplayText): PublishedText =>
					isMessage(text)
						? Object.fromEntries(renderers.map(([locale, render]) => [locale, render(text)]))
						: text;
			});

			/** Reads sections in one consistent snapshot of the owner's library. */
			const resolve = Effect.fn("PageResolver.resolve")(
				function* (viewer: Viewer, sources: readonly PageSection[], options: Options) {
					yield* db.run((q) =>
						q.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`),
					);
					const current = yield* library(viewer);
					const drafts = yield* Effect.forEach(sources, (source) =>
						Effect.map(resolveSource(viewer, current, source, options), (draft) => ({
							draft,
							source,
						})),
					);
					const localize = yield* localizer(
						drafts.flatMap(({ draft }) => (draft?.columns ?? []).flatMap(columnTexts)),
					);
					const finished = ({ draft, source }: (typeof drafts)[number]): ResolvedSection => {
						const empty: Draft = {
							rows: [],
							rule: {},
							columns: [],
							preview: missing,
							kind: emptyKind(source),
						};
						const { rows, kind, rule, chart, period, preview, memberOnly = false } = draft ?? empty;
						const columns = draft ? publishColumns(draft, localize) : [];
						const { keepUpdated: _keepUpdated, ...shown } =
							"keepUpdated" in source ? source : { ...source, keepUpdated: false };
						return {
							rows,
							kind,
							rule,
							chart,
							period,
							source,
							columns,
							memberOnly,
							digest: sha256Hex(
								stableStringify([
									shown,
									kind,
									chart,
									period,
									columns,
									draft === null,
									rows.map(({ membershipId: _membershipId, ...row }) => row),
								]),
							),
							preview: {
								sorts: [],
								name: null,
								fields: [],
								filters: [],
								excluded: 0,
								arguments: [],
								truncated: false,
								state: rows.length > 0 || isOwnWords(source) ? "ready" : "empty",
								...preview,
								id: source.id,
								total: rows.filter(({ part }) => part === null).length,
							},
						};
					};
					return drafts.map(finished);
				},
				(effect) => db.transaction(effect),
				Effect.tapCause((cause) => Effect.logDebug("Shared page could not be read", cause)),
				Effect.mapError(asSharingError),
			);
			return { run, resolve, library };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

/** The approval of a page: its header and everything its sections reveal. */
export const pageDigest = (
	draft: PageDraft,
	byline: null | string,
	sections: readonly { readonly digest: string }[],
) => {
	const { sections: _sections, ...header } = draft;
	return sha256Hex(stableStringify([header, byline, sections.map(({ digest }) => digest)]));
};
