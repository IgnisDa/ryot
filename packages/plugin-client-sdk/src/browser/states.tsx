import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, LoadMoreButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { ReactNode } from "react";

export type AddAction = {
	readonly label: Text;
	readonly searchesOnline: boolean;
	readonly open: (initialQuery?: string) => void;
};

const panel = "grid min-h-96 place-content-center justify-items-center gap-2 text-center";

export function BrowserInlineError({
	title,
	onRetry,
}: {
	readonly title: Text;
	readonly onRetry: () => void;
}) {
	const t = useT();
	return (
		<section className={panel}>
			<h2 className="text-heading font-semibold">{title}</h2>
			<Button variant="link" className="mt-2" onClick={onRetry}>
				{t(kernelMessage("common.action.try-again"))}
			</Button>
		</section>
	);
}

export function BrowserPagination({
	disabled,
	onLoadMore,
	isFetchingNextPage,
}: {
	readonly disabled: boolean;
	readonly onLoadMore: () => void;
	readonly isFetchingNextPage: boolean;
}) {
	const t = useT();
	return (
		<LoadMoreButton
			disabled={disabled}
			onClick={onLoadMore}
			isFetchingNextPage={isFetchingNextPage}
			icon={<AppIcon name="chevron-down" className="text-text" />}
			aria-label={t(
				kernelMessage(
					isFetchingNextPage ? "sdk.browser.loading-more-results" : "sdk.browser.load-more-results",
				),
			)}
			className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-surface-2 px-4 text-body text-text disabled:opacity-60 @2xl:h-8.5 @2xl:w-auto @2xl:border @2xl:border-border @2xl:bg-surface @2xl:text-label"
		/>
	);
}

export function BrowserEmpty({
	add,
	title,
	action,
	message,
}: {
	readonly action?: ReactNode;
	readonly title: Text | undefined;
	readonly add: undefined | AddAction;
	readonly message?: Text | undefined;
}) {
	const t = useT();
	return (
		<section className={panel}>
			<AppIcon size="2xl" name="library" className="text-text-muted" />
			<h2 className="text-heading font-semibold">
				{title ?? t(kernelMessage("sdk.browser.empty-title"))}
			</h2>
			{message === undefined ? null : <p className="text-body text-text-muted">{message}</p>}
			<div className="mt-2 flex flex-wrap justify-center gap-2 empty:hidden">
				{add && (
					<Button shortcut="A" onClick={() => add.open()}>
						<AppIcon name={add.searchesOnline ? "search" : "plus"} />
						{add.searchesOnline ? t(kernelMessage("sdk.browser.search-online")) : add.label}
					</Button>
				)}
				{action}
			</div>
		</section>
	);
}

export function BrowserNoMatches({
	add,
	name,
	query,
	filtered,
	onClearFilters,
}: {
	readonly name: string;
	readonly query: string;
	readonly filtered: boolean;
	readonly onClearFilters: () => void;
	readonly add: undefined | AddAction;
}) {
	const t = useT();
	const searched = query !== "";
	let message = t(kernelMessage("sdk.browser.no-filter-matches"));
	if (searched) {
		message = t(
			kernelMessage("sdk.browser.no-search-matches", {
				query,
				filters: filtered ? "filtered" : "unfiltered",
			}),
		);
	}
	return (
		<section className={panel}>
			<AppIcon size="2xl" name="search-x" className="text-text-muted" />
			<h2 className="text-heading font-semibold">
				{t(kernelMessage("sdk.browser.no-matches-title", { name }))}
			</h2>
			<p className="text-body text-text-muted">{message}</p>
			{filtered && (
				<Button className="mt-2" variant="secondary" onClick={onClearFilters}>
					{t(kernelMessage("sdk.filters.clear"))}
				</Button>
			)}
			{add?.searchesOnline && searched && (
				<div className="mt-2 grid w-full max-w-md justify-items-center gap-2">
					<Button size="lg" width="full" variant="secondary" onClick={() => add.open(query)}>
						<AppIcon name="globe" className="text-accent-text" />
						<span className="min-w-0 flex-1 truncate text-left">
							{t(kernelMessage("sdk.browser.search-online-for", { query }))}
						</span>
						<AppIcon name="arrow-right" className="text-text-muted" />
					</Button>
				</div>
			)}
		</section>
	);
}
