import type { EntityId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { paginationItems, usePagination } from "@ryot-io/plugin-client-sdk/react";
import { Button, LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { EntityPickerEntitiesPage } from "@ryot-io/ryotql-recipes/entity-picker";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import type { Effect } from "effect";
import { useState } from "react";

import {
	LoadingStatus,
	type LoadMaterialized,
	PickerSearchBar,
	ProviderChips,
	type ProviderPickerProps,
	ProviderSearchResults,
	useProviderEntityImports,
	useProviderSearch,
	useSearchDebounce,
} from "#/modules/provider-add/panel";
import { selectPreferredProvider } from "#/modules/provider-add/preferred-provider";
import type { ProviderAddLoadError, ProviderSearchSummary } from "#/modules/provider-add/service";
import { SheetFooter } from "#/modules/ui/sheet-modal";

type EntityPickPanelProps = ProviderPickerProps & {
	readonly loadMaterialized: LoadMaterialized;
	readonly onSelect: (entityId: EntityId) => void;
	readonly onCreate?: undefined | ((query: string) => void);
	readonly loadEntities: (input: {
		readonly query: string;
		readonly after: string | undefined;
	}) => Effect.Effect<EntityPickerEntitiesPage, ProviderAddLoadError>;
};

export function EntityPickPanel(props: EntityPickPanelProps) {
	const t = useT();
	const available = props.providers.status === "ready" ? props.providers.providers : [];
	const selected = selectPreferredProvider(available, props.selectedProviderId ?? null);
	const [query, setQuery] = useState(props.initialQuery ?? "");
	const [debouncedQuery, setDebouncedQuery] = useState(query);
	useSearchDebounce(query === debouncedQuery ? undefined : query, () => setDebouncedQuery(query));
	const trimmed = query.trim();

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="grid gap-3 p-4 pb-3">
				<PickerSearchBar
					query={query}
					onChange={setQuery}
					onClose={props.onClose}
					label={t(kernelMessage("common.action.search"))}
				/>
				{available.length > 1 ? (
					<ProviderChips
						providers={available}
						selectedProviderId={selected?.providerId}
						onSelect={(provider) => props.onSelectProvider(provider.providerId)}
					/>
				) : null}
			</div>

			<div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-4 pb-4">
				<ExistingEntities
					query={debouncedQuery}
					onSelect={props.onSelect}
					loadEntities={props.loadEntities}
				/>
				{selected === undefined || debouncedQuery.trim() === "" ? null : (
					<PickerProviderResults
						provider={selected}
						search={props.search}
						query={debouncedQuery}
						onSelect={props.onSelect}
						importEntity={props.importEntity}
						loadMaterialized={props.loadMaterialized}
					/>
				)}
			</div>

			{props.onCreate === undefined ? null : (
				<SheetFooter>
					<Button variant="secondary" onClick={() => props.onCreate?.(trimmed)}>
						<AppIcon name="plus" />
						{t(
							trimmed === ""
								? kernelMessage("client.provider-add.create-new")
								: kernelMessage("client.provider-add.create-query", { query: trimmed }),
						)}
					</Button>
				</SheetFooter>
			)}
		</div>
	);
}

function PickerProviderResults(
	props: { readonly query: string; readonly provider: ProviderSearchSummary } & Pick<
		EntityPickPanelProps,
		"search" | "onSelect" | "importEntity" | "loadMaterialized"
	>,
) {
	const t = useT();
	const providerName = t(props.provider.providerName);
	const pagination = useProviderSearch(props.search, {
		query: props.query,
		providerId: props.provider.providerId,
	});
	const imports = useProviderEntityImports({
		showImported: false,
		onImported: props.onSelect,
		importEntity: props.importEntity,
	});
	return (
		<section className="grid gap-2" aria-label={providerName}>
			<h3 className="text-body font-semibold text-text">{providerName}</h3>
			<ProviderSearchResults {...props} {...imports} pagination={pagination} />
		</section>
	);
}

function ExistingEntities(props: {
	readonly query: string;
	readonly onSelect: (entityId: EntityId) => void;
	readonly loadEntities: EntityPickPanelProps["loadEntities"];
}) {
	const t = useT();
	const pagination = usePagination<EntityPickerEntitiesPage, string | undefined>({
		identity: props.query,
		initialPageParam: undefined,
		getNextPageParam: nextPageCursor,
		load: (after) => props.loadEntities({ after, query: props.query }),
	});
	const entities = paginationItems(
		pagination.pages,
		(page) => page.items,
		(entity) => entity.id,
	);
	if (pagination.pages.length === 0) {
		return pagination.isError ? (
			<div className="grid justify-items-center gap-2">
				<StatusMessage tone="error">
					{t(kernelMessage("client.provider-add.existing.load-failed"))}
				</StatusMessage>
				<Button onClick={pagination.retry}>{t(kernelMessage("common.action.try-again"))}</Button>
			</div>
		) : (
			<LoadingStatus
				className="py-4"
				label={t(kernelMessage("client.provider-add.existing.loading"))}
			/>
		);
	}
	return (
		<section
			className="grid gap-1"
			aria-label={t(kernelMessage("client.provider-add.existing.label"))}
		>
			{entities.length === 0 ? (
				<p className="text-body text-text-muted">
					{t(
						props.query.trim() === ""
							? kernelMessage("client.provider-add.existing.empty")
							: kernelMessage("client.provider-add.existing.no-matches", { query: props.query }),
					)}
				</p>
			) : (
				entities.map((entity) => (
					<Button
						width="full"
						key={entity.id}
						variant="ghost"
						className="justify-start"
						onClick={() => props.onSelect(entity.id)}
					>
						{entity.name}
					</Button>
				))
			)}
			{pagination.errorOperation === "append" ? (
				<StatusMessage tone="error" className="text-body">
					{t(kernelMessage("client.provider-add.existing.more-failed"))}
				</StatusMessage>
			) : null}
			{pagination.hasNextPage ? (
				<LoadMoreButton
					disabled={pagination.isFetching}
					onClick={pagination.fetchNextPage}
					isFetchingNextPage={pagination.isFetchingNextPage}
					label={t(kernelMessage("client.provider-add.existing.load-more"))}
					loadingLabel={t(kernelMessage("client.provider-add.existing.loading-more"))}
				/>
			) : null}
		</section>
	);
}
