import type { BrowseSortChoice } from "@ryot-io/ryotql-recipes/browse";
import { useMemo } from "react";

export type BrowserSorting = {
	readonly choices: readonly BrowseSortChoice[];
	readonly toggle: (choice: BrowseSortChoice) => void;
	readonly current:
		undefined | { readonly choice: BrowseSortChoice; readonly direction: "asc" | "desc" };
};

export const selectedSorting = (
	choices: readonly BrowseSortChoice[],
	sort: string,
): BrowserSorting["current"] => {
	const choice = choices.find(({ key }) => sort === `${key}-asc` || sort === `${key}-desc`);
	return choice && { choice, direction: sort === `${choice.key}-asc` ? "asc" : "desc" };
};

export const useBrowserSorting = ({
	sort,
	onSort,
	choices,
	current,
}: Pick<BrowserSorting, "choices" | "current"> & {
	readonly sort: string;
	readonly onSort: (sort: string) => void;
}): BrowserSorting =>
	useMemo(
		() => ({
			choices,
			current,
			toggle: ({ key, defaultDirection }) => {
				const opposite = defaultDirection === "asc" ? "desc" : "asc";
				const selected = sort === `${key}-${defaultDirection}`;
				onSort(`${key}-${selected ? opposite : defaultDirection}`);
			},
		}),
		[choices, current, onSort, sort],
	);
