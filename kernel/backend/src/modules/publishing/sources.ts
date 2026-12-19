import { isDeepStrictEqual } from "node:util";

import {
	itemFields,
	type ListSource,
	MAX_PAGE_SECTIONS,
	MAX_TITLE_LENGTH,
	type PageDraft,
	type PageSection,
	type ShareSources,
	type ShareTarget,
	type StartingPointReference,
	type StartPage,
} from "@ryot-io/contract/modules/publishing/schemas";
import { PluginId } from "@ryot-io/contract/schema/brands";
import { resolveInterfaceLocale } from "@ryot-io/contract/schema/user-preferences";
import {
	type DisplayText,
	isMessage,
	messageNamespaces,
	stampNamespace,
} from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { allCollectionsRecipe } from "@ryot-io/ryotql-recipes/collections";
import {
	publishableItemsRecipe,
	publishableTypesRecipe,
	publishableViewsRecipe,
} from "@ryot-io/ryotql-recipes/publishing";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Context, Effect, Layer } from "effect";

import { generateOpaqueTicket } from "#platform/http/opaque-tickets";
import { MessageRegistry } from "#platform/messages";

import { asSharingError, sharingError } from "./errors";
import { schemaKey } from "./fields";
import { PageResolver, type ResolvedSection, type Viewer } from "./resolve";

/** How many measured items, such as body measurements, are offered as numbers. */
const MAX_MEASURED_ITEMS = 24;
const PROFILE_LISTS = 3;

type ListOption = ShareSources["lists"][number];
type Numbers = Extract<PageSection, { kind: "numbers" }>;
type Library = Effect.Success<ReturnType<PageResolver["Service"]["library"]>>;

const sectionId = () => generateOpaqueTicket();

const listSection = (
	source: ListSource,
	rest: Partial<Extract<PageSection, { kind: "list" }>> = {},
): PageSection => ({
	include: [],
	show: "gallery",
	id: sectionId(),
	keepUpdated: false,
	...rest,
	source,
	kind: "list",
});

const itemSection = (
	entityId: Extract<PageSection, { kind: "item" }>["entityId"],
): PageSection => ({ entityId, include: [], kind: "item", id: sectionId(), keepUpdated: false });

const targetSection = (target: ShareTarget): PageSection => {
	const base = { id: sectionId(), keepUpdated: false };
	switch (target.kind) {
		case "item":
		case "entry":
			return { ...base, ...target, include: [] };
		case "list":
			return { ...base, ...target, include: [], show: "gallery" };
		case "numbers":
			break;
	}
	return { ...base, ...target };
};

const pageTitle = (text: string) => text.trim().slice(0, MAX_TITLE_LENGTH).trim();

const hasItems = ({ rows }: ResolvedSection) => rows.length > 0;

/** Numbers say nothing by themselves, so each starts with a heading. */
const numbersName = ({ source, preview }: ResolvedSection) =>
	source.kind === "numbers" ? (preview.name ?? undefined) : undefined;

/** Starts a section with the facts its items have, and a layout that suits them. */
const withDefaults = ({ source, preview }: ResolvedSection): PageSection => {
	if (!("include" in source)) {
		return source;
	}
	const include = preview.fields.flatMap(({ id, filled, included }) =>
		filled && included ? [id] : [],
	);
	return source.kind === "list" && source.show === "gallery" && !include.includes(itemFields.cover)
		? { ...source, include, show: "list" }
		: { ...source, include };
};

type Suggestion = {
	readonly icon: string;
	readonly title: DisplayText;
	readonly description: DisplayText;
	readonly reference: StartingPointReference;
	readonly choose: ShareSources["startingPoints"][number]["choose"];
	readonly sections: readonly {
		readonly source: PageSection;
		readonly heading?: undefined | DisplayText;
	}[];
};

const profile = (viewer: Viewer, options: readonly ListOption[]): Suggestion => ({
	icon: "user",
	choose: null,
	title: viewer.user.name,
	reference: { kind: "profile" },
	description: kernelMessage("publishing.profile.description"),
	sections: options
		.filter(({ source }) => source.kind === "collection")
		.map(({ name, source }) => ({ heading: name, source: listSection(source, { show: "shelf" }) })),
});

/** What can be put on a page, and the pages Ryot suggests. */
const declaredPoints = ({ plugins }: Library) =>
	[...plugins.values()].flatMap(({ plugin, sections }) =>
		Object.entries(sections.startingPoints ?? {}).map(([slug, point]): Suggestion => {
			const stamp = (text: typeof point.title) => stampNamespace(plugin.pluginId, text);
			const item = point.sections.find((section) => section.kind === "item");
			return {
				icon: point.icon,
				title: stamp(point.title),
				description: stamp(point.description),
				reference: { slug, kind: "plugin", scope: plugin.scope, packageId: plugin.packageId },
				choose: item
					? { entitySchemaSlug: item.entitySchemaSlug, pluginId: PluginId.make(plugin.pluginId) }
					: null,
				sections: point.sections.flatMap((section) => {
					const heading = section.heading && stamp(section.heading);
					if (section.kind === "item") {
						return [];
					}
					if (section.kind === "numbers") {
						return [
							{
								heading,
								source: {
									id: sectionId(),
									keepUpdated: false,
									kind: "numbers" as const,
									arguments: section.arguments ?? {},
									query: { scope: plugin.scope, query: section.query, packageId: plugin.packageId },
								},
							},
						];
					}
					const { view, sort, show, limit, filter } = section;
					return [
						{
							heading,
							source: listSection(
								{
									kind: "view",
									reference: {
										slug: view,
										kind: "plugin",
										pluginId: PluginId.make(plugin.pluginId),
									},
								},
								{
									...(sort === undefined ? {} : { sort }),
									...(show === undefined ? {} : { show }),
									...(limit === undefined ? {} : { limit }),
									...(filter === undefined ? {} : { filter }),
								},
							),
						},
					];
				}),
			};
		}),
	);

export class PageSources extends Context.Service<PageSources>()(
	"@ryot-io/kernel-backend/modules/publishing/sources/PageSources",
	{
		make: Effect.gen(function* () {
			const resolver = yield* PageResolver;
			const messages = yield* MessageRegistry;

			const lists = Effect.fnUntraced(function* (viewer: Viewer) {
				const { items: collections } = yield* readAllPages((after) =>
					resolver.run(viewer, allCollectionsRecipe, {
						pages: { collections: after === undefined ? {} : { after } },
					}),
				);
				const { items: views } = yield* readAllPages((after) =>
					resolver.run(viewer, publishableViewsRecipe, {
						pages: { views: after === undefined ? {} : { after } },
					}),
				);
				return [
					...collections.map(({ id, name }): ListOption => ({
						name,
						icon: null,
						source: { id, kind: "collection" },
					})),
					...views.map(({ name, icon, reference }): ListOption => ({
						name,
						icon,
						source: { reference, kind: "view" },
					})),
				];
			});

			/** Every declared number with the choices it starts from, including those without data. */
			const numbers = Effect.fnUntraced(function* (viewer: Viewer, { plugins }: Library) {
				const options: Array<{ readonly source: Numbers; readonly label: DisplayText }> = [];
				for (const { plugin, sections } of plugins.values()) {
					for (const [query, definition] of Object.entries(sections.queries ?? {})) {
						const publishing = definition.kind === "document" ? definition.publishing : undefined;
						if (!plugin.isExecutable || !publishing || publishing.kind === "part") {
							continue;
						}
						const starts = Object.fromEntries(
							Object.entries(publishing.offered ?? {}).map(([key, { choices }]) => [
								key,
								choices[0].value,
							]),
						);
						const { item } = publishing;
						const picked =
							item === undefined
								? [{}]
								: (yield* resolver.run(
										viewer,
										publishableItemsRecipe(
											{ slug: item.entitySchemaSlug, pluginId: PluginId.make(plugin.pluginId) },
											MAX_MEASURED_ITEMS,
										),
									)).map(({ id }) => ({ [item.parameter]: id }));
						for (const choice of picked) {
							options.push({
								label: stampNamespace(plugin.pluginId, publishing.label),
								source: {
									kind: "numbers",
									id: sectionId(),
									keepUpdated: false,
									arguments: { ...starts, ...choice },
									query: { query, scope: plugin.scope, packageId: plugin.packageId },
								},
							});
						}
					}
				}
				return options;
			});

			const sources = Effect.fn("PageSources.sources")(function* (viewer: Viewer) {
				const library = yield* resolver.library(viewer);
				const options = yield* lists(viewer);
				const owned = new Set((yield* resolver.run(viewer, publishableTypesRecipe)).map(schemaKey));
				const offered = yield* numbers(viewer, library);
				const points = [...declaredPoints(library), profile(viewer, options)];
				const listed = options.map((option) => ({
					option,
					source: listSection(option.source, { limit: 1 }),
				}));
				const wanted = [
					...listed.map(({ source }) => source),
					...offered.map(({ source }) => source),
					...points.flatMap(({ sections }) =>
						sections.map(({ source }) =>
							source.kind === "list" ? { ...source, limit: 1 } : source,
						),
					),
				];
				const filled = new Map(
					(yield* resolver.resolve(viewer, wanted, { describe: false })).flatMap((section) =>
						hasItems(section) ? [[section.source.id, section] as const] : [],
					),
				);
				const available = [];
				for (const { choose, sections, ...point } of points) {
					const [item] = choose
						? yield* resolver.run(
								viewer,
								publishableItemsRecipe(
									{ pluginId: choose.pluginId, slug: choose.entitySchemaSlug },
									1,
								),
							)
						: [];
					if (choose ? item : sections.some(({ source }) => filled.has(source.id))) {
						available.push({
							choose,
							icon: point.icon,
							reference: point.reference,
							description: point.description,
							title:
								point.reference.kind === "profile"
									? kernelMessage("publishing.profile.title")
									: point.title,
						});
					}
				}
				return {
					startingPoints: available,
					lists: listed.flatMap(({ option, source }) => (filled.has(source.id) ? [option] : [])),
					items: library.definitions.entitySchemas.flatMap((schema) =>
						schema.isEffective &&
						schema.pluginId !== null &&
						owned.has(schemaKey(schema)) &&
						library.plugins.get(schema.pluginId)?.sections.client?.entities?.[schema.slug]
							? [
									{
										label: schema.name,
										entitySchemaSlug: schema.slug,
										pluginId: PluginId.make(schema.pluginId),
									},
								]
							: [],
					),
					numbers: offered.flatMap(({ label, source }) => {
						const section = filled.get(source.id);
						const name = section?.preview.name;
						return section
							? [
									{
										label,
										query: source.query,
										arguments: source.arguments,
										name: typeof name === "string" ? name : null,
										presentation:
											section.kind === "series" ? ("series" as const) : ("totals" as const),
									},
								]
							: [];
					}),
				} satisfies ShareSources;
			}, Effect.mapError(asSharingError));

			const renderer = Effect.fnUntraced(function* (
				{ user }: Viewer,
				texts: readonly (null | undefined | DisplayText)[],
			) {
				const { render } = yield* messages.renderer(
					resolveInterfaceLocale(user.preferences),
					new Set(texts.flatMap((text) => (isMessage(text) ? [...messageNamespaces(text)] : []))),
				);
				return (text: DisplayText): string => (isMessage(text) ? render(text) : text);
			});

			/** A page ready to share: the facts its items have, and nothing about the owner. */
			const start = Effect.fn("PageSources.start")(function* (
				viewer: Viewer,
				request: typeof StartPage.Type,
			) {
				const base = { byline: true, accent: "default" } as const;
				if (request.kind === "target") {
					const { target } = request;
					const [resolved] = yield* resolver.resolve(viewer, [targetSection(target)], {
						describe: true,
					});
					if (!resolved || resolved.preview.state === "missing" || !resolved.preview.name) {
						return yield* sharingError("unavailable");
					}
					const { name } = resolved.preview;
					const render = yield* renderer(viewer, [name]);
					return {
						...base,
						title: pageTitle(render(name)),
						sections: [withDefaults(resolved)],
					} satisfies PageDraft;
				}
				const { reference } = request;
				const library = yield* resolver.library(viewer);
				const point =
					reference.kind === "profile"
						? profile(viewer, yield* lists(viewer))
						: declaredPoints(library).find((candidate) =>
								isDeepStrictEqual(candidate.reference, reference),
							);
				if (!point || (point.choose && !request.entityId)) {
					return yield* sharingError("unavailable");
				}
				const wanted = [
					...(request.entityId === undefined
						? []
						: [{ heading: undefined, source: itemSection(request.entityId) }]),
					...point.sections,
				];
				const headings = new Map(wanted.map(({ source, heading }) => [source.id, heading]));
				const resolved = yield* resolver.resolve(
					viewer,
					wanted.map(({ source }) => source),
					{ describe: true },
				);
				const sections = resolved
					.filter(hasItems)
					.map((section) => ({
						section,
						heading: headings.get(section.source.id) ?? numbersName(section),
					}));
				const item = request.entityId === undefined ? undefined : resolved[0]?.preview.name;
				const title = item ?? point.title;
				const render = yield* renderer(viewer, [title, ...sections.map(({ heading }) => heading)]);
				const drafted = ({ section, heading }: (typeof sections)[number]) => ({
					...withDefaults(section),
					...(heading ? { heading: pageTitle(render(heading)) } : {}),
				});
				return {
					...base,
					title: pageTitle(render(title)),
					sections: sections
						.slice(0, reference.kind === "profile" ? PROFILE_LISTS : MAX_PAGE_SECTIONS)
						.map(drafted),
				} satisfies PageDraft;
			}, Effect.mapError(asSharingError));

			return { start, sources };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
