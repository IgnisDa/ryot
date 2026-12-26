import {
	type EntitySchemaReference,
	sameDeclaration,
} from "@ryot-io/contract/modules/plugins/references";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import {
	paginationItems,
	useRyotInfiniteQuery,
	useRyotQuery,
	useRyotSchedule,
} from "@ryot-io/plugin-client-sdk/react";
import { displayValueText } from "@ryot-io/plugin-ui-sdk/table";
import { librarySearchViewsRecipe } from "@ryot-io/ryotql-recipes/saved-view-records";
import type { LibrarySearchHit } from "@ryot-io/ryotql-recipes/saved-views";
import { Effect, Result } from "effect";
import { useEffect, useMemo, useState } from "react";

import { defineKernelQuery, type KernelOperationContext } from "#/host-services";
import { arrangementQuery } from "#/modules/applications/service";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";

import { type LibraryPage, loadLibraryPage, SEARCH_DEBOUNCE_MS } from "./search";
import { type LibraryView, libraryViews } from "./views";

const viewsQuery = defineKernelQuery(({ client }: KernelOperationContext<undefined>) =>
	client.data.query(librarySearchViewsRecipe, {}).pipe(Effect.map(({ items }) => items)),
);

type LibrarySearchInput = {
	readonly query: string;
	readonly excluding: readonly string[];
	readonly views: readonly LibraryView[];
};

const pageQuery = defineKernelQuery(
	({
		input,
		client,
	}: KernelOperationContext<
		LibrarySearchInput & { readonly cursors: LibraryPage["nextCursors"] }
	>) =>
		loadLibraryPage({
			...input,
			execute: (request) => client.data.execute(request, Result.succeed),
		}),
	{ cancelOnUnmount: true },
);

export type LibraryItem = Pick<LibrarySearchHit, "name" | "image"> & {
	readonly icon: string;
	readonly type: string;
	readonly hasArt: boolean;
	readonly entityId: EntityId;
	readonly detail: string | undefined;
};

const noEntities: readonly EntityId[] = [];

const searchesItems = (view: LibraryView, schema: undefined | EntitySchemaReference) =>
	view.settings.subject.schemas.every(
		(subject) =>
			subject.owner.kind === "plugin" &&
			(schema === undefined ||
				sameDeclaration({ slug: subject.slug, owner: subject.owner }, schema)),
	);

/** The person's own items matching a query, of one schema or of every plugin's. */
export function useLibrarySearch(input: {
	readonly query: string;
	readonly enabled: boolean;
	readonly schema?: undefined | EntitySchemaReference;
	readonly excluding?: undefined | readonly EntityId[];
}) {
	const t = useT();
	const formatters = useFormatters();
	const schedule = useRyotSchedule();
	const { catalog } = usePluginCatalog();
	const arrangement = useRyotQuery(arrangementQuery);
	const records = useRyotQuery(viewsQuery, undefined, { refreshOnMutation: false });
	const { schema, enabled, excluding = noEntities } = input;
	const query = input.query.trim();
	const [searched, setSearched] = useState(query);
	useEffect(() => schedule.after(SEARCH_DEBOUNCE_MS, () => setSearched(query)), [query, schedule]);
	const views = useMemo(
		() =>
			arrangement.data === undefined || records.data === undefined
				? undefined
				: libraryViews(records.data, t, {
						plugins: catalog,
						destinations: arrangement.data.catalog,
					}).filter((view) => searchesItems(view, schema)),
		[arrangement.data, records.data, catalog, schema, t],
	);
	const result = useRyotInfiniteQuery(
		pageQuery,
		{ excluding, query: searched, views: views ?? [] },
		{
			skipPageRefresh: true,
			initialPageParam: null,
			enabled: enabled && views !== undefined,
			getNextPageParam: ({ nextCursors }) => nextCursors,
			getPageInput: (search, cursors: LibraryPage["nextCursors"]) => ({ ...search, cursors }),
		},
	);
	const current = searched === query;
	const items = useMemo(
		(): readonly LibraryItem[] =>
			current
				? paginationItems(
						result.pages,
						(page) => page.hits,
						({ hit }) => hit.entityId,
					).map(({ hit, view }) => {
						const detail =
							hit.subtitle === null ? "" : displayValueText(t, formatters, hit.subtitle);
						return {
							name: hit.name,
							icon: view.icon,
							type: view.name,
							image: hit.image,
							entityId: EntityId.make(hit.entityId),
							detail: detail === "" ? undefined : detail,
							hasArt: view.settings.summary.image !== null,
						};
					})
				: [],
		[current, formatters, result.pages, t],
	);
	const sourcesFailed = views === undefined && (arrangement.isError || records.isError);
	const failed =
		sourcesFailed || (current && (result.isError || result.pages.some((page) => page.failed)));
	return {
		items,
		failed,
		loadMore: result.fetchNextPage,
		isFetchingNextPage: result.isFetchingNextPage,
		hasMore: current && result.hasNextPage && !failed,
		pending:
			enabled &&
			!sourcesFailed &&
			(!current || (result.isFetching && !result.isFetchingNextPage) || result.isPending),
		retry: () => {
			if (sourcesFailed) {
				arrangement.refetch();
				records.refetch();
			} else {
				result.refetch();
			}
		},
	};
}
