import {
	type EntitySchemaReference,
	sameDeclaration,
} from "@ryot-io/contract/modules/plugins/references";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotQuery, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	ActionSearch,
	ActionSearchInput,
	ActionSearchResults,
	IconButton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import {
	type LibraryDestination,
	libraryDestinationsRecipe,
} from "@ryot-io/ryotql-recipes/library-destinations";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { arrangementQuery } from "#/modules/applications/service";
import type { Arrangement } from "#/modules/home/daily-actions";
import { EntityPickerModal } from "#/modules/provider-add/modal";
import { SheetModal } from "#/modules/ui/sheet-modal";

const destinationsQuery = createRyotQuery<boolean, readonly LibraryDestination[], Error>(
	({ input, client }) =>
		input
			? readAllPages((after) =>
					client.data.query(
						libraryDestinationsRecipe,
						{},
						{ pages: { destinations: { after, limit: 100 } } },
					),
				).pipe(Effect.map((page) => page.items))
			: Effect.succeed([]),
);

type LibraryAddProps = {
	readonly onClose: () => void;
	/** Leaves the dialog for an item or for the page that creates one. */
	readonly onOpen: (href: string) => void;
	readonly onBack: (query: string) => void;
	readonly initialQuery?: string | undefined;
	readonly destinations: readonly LibraryDestination[];
	readonly initialLibrary?: LibraryDestination["library"];
	readonly initialSchema?: undefined | EntitySchemaReference;
};

export function useLibraryDestinations(open: boolean) {
	return useRyotQuery(destinationsQuery, open, { refreshOnMutation: false });
}

/** What the person tracks first, in their own order, then what plugins suggest tracking. */
const destinationRank = (arrangement: undefined | Arrangement) => {
	const order = new Map<string, number>();
	const catalog = arrangement?.catalog ?? [];
	const byKey = new Map(catalog.map((destination) => [destination.key, destination]));
	const listed = [
		...(arrangement?.active ?? []).flatMap((key) => byKey.get(key) ?? []),
		...catalog.filter(({ tracker }) => tracker?.suggested === true),
	];
	for (const { search, packageId } of listed) {
		for (const slug of search) {
			const key = `${packageId}:${slug}`;
			if (!order.has(key)) {
				order.set(key, order.size);
			}
		}
	}
	return ({ schema, packageId }: LibraryDestination) =>
		order.get(`${packageId}:${schema.slug}`) ?? order.size;
};

export function LibraryAdd(props: LibraryAddProps) {
	const t = useT();
	const formatters = useFormatters();
	const arrangement = useRyotQuery(arrangementQuery);
	const [query, setQuery] = useState(props.initialQuery ?? "");
	const [filter, setFilter] = useState("");
	const [selected, setSelected] = useState(
		() =>
			props.initialSchema ??
			(props.destinations.length === 1 ? props.destinations[0].schema : undefined),
	);
	const current =
		selected && props.destinations.find((item) => sameDeclaration(item.schema, selected));
	const [choosing, setChoosing] = useState(!selected);
	const input = useRef<HTMLInputElement>(null);
	const choose = (value: string) => {
		setQuery(value);
		setFilter("");
		setChoosing(true);
	};
	const library =
		current?.library ??
		(selected && props.initialSchema && sameDeclaration(selected, props.initialSchema)
			? props.initialLibrary
			: undefined);
	if (selected && library && !choosing) {
		return (
			<EntityPickerModal
				schema={selected}
				library={library}
				initialQuery={query}
				onOpen={props.onOpen}
				onClose={props.onClose}
				destination={
					current
						? {
								icon: current.icon,
								name: t(current.name),
								onChange: props.destinations.length > 1 ? choose : undefined,
								onBack: props.destinations.length > 1 ? choose : props.onBack,
							}
						: undefined
				}
			/>
		);
	}
	const title = t(kernelMessage("client.provider-add.type-title"));
	const rank = destinationRank(arrangement.data);
	const byWorkspace = new Map<string, LibraryDestination[]>();
	for (const item of props.destinations) {
		const key = item.schema.owner.pluginId;
		const items = byWorkspace.get(key);
		if (items) {
			items.push(item);
		} else {
			byWorkspace.set(key, [item]);
		}
	}
	const best = (items: readonly LibraryDestination[]) => Math.min(...items.map(rank));
	const workspaces = [...byWorkspace].sort(([, left], [, right]) => best(left) - best(right));
	const groups = workspaces
		.map(([key, items]) => ({
			key,
			label: t(items[0].workspace),
			items: items
				.sort(
					(left, right) =>
						rank(left) - rank(right) || formatters.compareText(t(left.name), t(right.name)),
				)
				.filter((item) =>
					[t(item.name), t(item.workspace)].some((label) =>
						label.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
					),
				)
				.map((item) => ({
					key: item.id,
					label: t(item.name),
					onSelect: () => {
						setSelected(item.schema);
						setChoosing(false);
					},
					content: (
						<>
							<AppIcon name={item.icon} />
							<span className="flex-1">{t(item.name)}</span>
							<AppIcon name={current?.id === item.id ? "check" : "chevron-right"} />
						</>
					),
				})),
		}))
		.filter((group) => group.items.length);
	const back = () => {
		if (current && props.initialSchema) {
			setChoosing(false);
		} else {
			props.onBack(query);
		}
	};
	return (
		<SheetModal label={title} onClose={back} initialFocusRef={input}>
			<div className="flex items-center gap-2 px-4 pt-4">
				<IconButton onClick={back} label={t(kernelMessage("common.action.back"))}>
					<AppIcon name="chevron-left" />
				</IconButton>
				<h2 className="flex-1 text-heading font-semibold">{title}</h2>
				<IconButton onClick={props.onClose} label={t(kernelMessage("common.action.close"))}>
					<AppIcon name="x" />
				</IconButton>
			</div>
			{query && (
				<div className="flex items-center gap-2 px-5 pt-2">
					<AppIcon name="search" />
					<span className="min-w-0 flex-1 truncate">{query}</span>
					{!props.initialLibrary && (
						<IconButton
							onClick={() => props.onBack(query)}
							label={t(kernelMessage("common.action.search"))}
						>
							<AppIcon name="pencil" />
						</IconButton>
					)}
				</div>
			)}
			<ActionSearch autoHighlight query={filter} groups={groups} onQueryChange={setFilter}>
				<div className="mx-4 my-3 flex items-center gap-2 rounded-md border border-border-emphasis px-3 focus-within:border-focus">
					<AppIcon name="search" />
					<ActionSearchInput
						ref={input}
						busy={false}
						label={title}
						placeholder={t(kernelMessage("client.provider-add.filter-types"))}
					/>
				</div>
				<div className="min-h-0 overflow-y-auto px-3 pb-4">
					{groups.length === 0 && (
						<p role="status">{t(kernelMessage("client.provider-add.no-types"))}</p>
					)}
					<ActionSearchResults label={title} />
				</div>
			</ActionSearch>
		</SheetModal>
	);
}
