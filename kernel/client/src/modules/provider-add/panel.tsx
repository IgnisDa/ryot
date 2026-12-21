import type {
	ProviderLibraryEntryEvent,
	SearchProviderEntitiesBody,
	SearchProviderEntitiesResponse,
	SearchProviderOptionsResponse,
} from "@ryot-io/contract/modules/entity-providers/schemas";
import type {
	EntityId,
	EntitySchemaSlug,
	SandboxProviderId,
} from "@ryot-io/contract/schema/brands";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	paginationItems,
	type RyotQuery,
	usePagination,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	ChipRadioGroup,
	EmptyState,
	IconButton,
	LoadMoreButton,
	Select,
	Spinner,
	StatusMessage,
	useFieldEscape,
	useValueChange,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import {
	initialSchemaFormValues,
	type SchemaAssetRenderer,
	type SchemaAssetUpload,
	type SchemaFileUpload,
	SchemaForm,
	type SchemaFormValues,
	toSchemaFormPayload,
	useSchemaForm,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import clsx from "clsx";
import { Effect, Match } from "effect";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import {
	createProviderEntityImportState,
	type ProviderEntityImportEntry,
	providerEntityImportEntry,
	setProviderEntityImportEntry,
} from "#/modules/provider-add/import-controller";
import { selectPreferredProvider } from "#/modules/provider-add/preferred-provider";
import { ProviderSearchResultRow } from "#/modules/provider-add/result-row";
import { buildSearchPayload } from "#/modules/provider-add/search-controller";
import { describeSearchFailure, transportFailure } from "#/modules/provider-add/search-failure";
import type { ProviderAddLoadError, ProviderSearchSummary } from "#/modules/provider-add/service";
import { LoadErrorState } from "#/modules/ui/load-error-state";
import { schemaFormReorderFeedback } from "#/modules/ui/schema-form-feedback";
import { SheetFooter } from "#/modules/ui/sheet-modal";
import { useFormSeed } from "#/modules/ui/use-form-seed";

export const SEARCH_DEBOUNCE_MS = 350;

type ProviderSearchInput = {
	readonly query: string;
	readonly providerId: SandboxProviderId;
	readonly options?: undefined | NonNullable<SearchProviderEntitiesBody["options"]>;
};

const nonEmptySearchOptions = (
	options: NonNullable<SearchProviderEntitiesBody["options"]>,
): undefined | NonNullable<SearchProviderEntitiesBody["options"]> =>
	Object.keys(options).length === 0 ? undefined : options;

export type ProviderEntityLinks = ReadonlyMap<string, EntityId>;

export type LoadMaterialized = (
	input: ProviderExternalIds,
) => Effect.Effect<ReadonlySet<string>, ProviderAddLoadError>;

export type ProviderSummariesState =
	| { readonly status: "failed" }
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly providers: readonly ProviderSearchSummary[] };

export type ProviderPickerProps = {
	readonly onClose: () => void;
	readonly initialQuery?: string | undefined;
	readonly providers: ProviderSummariesState;
	readonly importEntity: ImportProviderEntity;
	readonly selectedProviderId: undefined | SandboxProviderId;
	readonly onSelectProvider: (providerId: SandboxProviderId) => void;
	readonly search: (
		payload: SearchProviderEntitiesBody,
	) => Effect.Effect<SearchProviderEntitiesResponse, ProviderAddLoadError>;
};

type ProviderExternalIds = {
	readonly providerId: SandboxProviderId;
	readonly externalIds: readonly [string, ...string[]];
};

type LibrarySearchScope = {
	readonly relationshipSlug: string;
	readonly librarySchemaSlug: string;
	readonly entitySchemaSlug: EntitySchemaSlug;
};

type LibrarySearchResults = {
	readonly entryEvent: null | ProviderLibraryEntryEvent;
	readonly loadEntityLinks: (
		input: LibrarySearchScope & ProviderExternalIds,
	) => Effect.Effect<ProviderEntityLinks, ProviderAddLoadError>;
};

type ImportProviderEntity = (input: {
	readonly externalId: string;
	readonly providerId: SandboxProviderId;
	readonly entryEventSchemaSlug?: string | undefined;
	readonly onProgress: (entry: ProviderEntityImportEntry) => void;
}) => Effect.Effect<ProviderEntityImportEntry, ProviderAddLoadError>;

type ProviderSearchSessionProps = ProviderSearchPanelProps &
	ReturnType<typeof useProviderEntityImports> & {
		readonly query: string;
		readonly provider: ProviderSearchSummary;
		readonly onQueryChange: (query: string) => void;
		readonly savedOptions: Map<SandboxProviderId, SchemaFormValues>;
	};

type ProviderSearchPanelProps = ProviderPickerProps &
	LibrarySearchScope &
	LibrarySearchResults & {
		readonly uploadFile: SchemaFileUpload;
		readonly uploadAsset: SchemaAssetUpload;
		readonly renderAsset: SchemaAssetRenderer;
		readonly onImported: (entityId: EntityId) => void;
		readonly onCreateCustom?: undefined | ((query: string) => void);
		readonly searchOptionsQuery: RyotQuery<SandboxProviderId, SearchProviderOptionsResponse, Error>;
		readonly destination?:
			| undefined
			| {
					readonly name: Text;
					readonly icon: string;
					readonly onBack: (query: string) => void;
					readonly onChange: undefined | ((query: string) => void);
			  };
	};

export function LoadingStatus(props: { readonly label: string; readonly className?: string }) {
	return (
		<div
			role="status"
			aria-label={props.label}
			className={clsx("flex justify-center text-text-muted", props.className)}
		>
			<Spinner />
		</div>
	);
}

export function useProviderSearch(
	search: ProviderPickerProps["search"],
	input: undefined | ProviderSearchInput,
) {
	return usePagination<SearchProviderEntitiesResponse, number>({
		initialPageParam: 1,
		enabled: input !== undefined,
		identity: JSON.stringify(input),
		getNextPageParam: (page) => page.details?.nextPage ?? null,
		load: (page) =>
			input === undefined ? Effect.interrupt : search(buildSearchPayload({ ...input, page })),
	});
}

export function useSearchDebounce(query: string | undefined, onDebounced: () => void) {
	const timer = useRef<undefined | ReturnType<typeof setTimeout>>(undefined);
	const submit = useEffectEvent(onDebounced);
	useEffect(() => {
		if (query === undefined) {
			return undefined;
		}
		const scheduled = setTimeout(submit, SEARCH_DEBOUNCE_MS);
		timer.current = scheduled;
		return () => clearTimeout(scheduled);
	}, [query]);
	return () => clearTimeout(timer.current);
}

export function ProviderChips(props: {
	readonly providers: readonly ProviderSearchSummary[];
	readonly selectedProviderId: undefined | SandboxProviderId;
	readonly onSelect: (provider: ProviderSearchSummary) => void;
}) {
	const t = useT();
	const options = props.providers.map((provider) => ({
		provider,
		value: provider.providerId,
		label: t(provider.providerName),
	}));

	return (
		<ChipRadioGroup
			overflow="scroll"
			options={options}
			className="-mx-4 px-4"
			value={props.selectedProviderId}
			label={t(kernelMessage("client.provider-add.provider-label"))}
			onChange={(value) => {
				const selected = options.find((option) => option.value === value);
				if (selected !== undefined) {
					props.onSelect(selected.provider);
				}
			}}
		/>
	);
}

export function ProviderSearchPanel(props: ProviderSearchPanelProps) {
	const available = props.providers.status === "ready" ? props.providers.providers : [];
	const selected = selectPreferredProvider(available, props.selectedProviderId ?? null);
	const [query, setQuery] = useState(props.initialQuery ?? "");
	const [savedOptions] = useState(() => new Map<SandboxProviderId, SchemaFormValues>());
	const { importItem, importState } = useProviderEntityImports({
		showImported: true,
		onImported: props.onImported,
		importEntity: props.importEntity,
	});
	const session = {
		...props,
		query,
		importItem,
		importState,
		savedOptions,
		onQueryChange: setQuery,
	};
	if (selected === undefined) {
		return <ProviderSearchLayout {...session} />;
	}
	return <ProviderSearchSession key={selected.providerId} {...session} provider={selected} />;
}

export function useProviderEntityImports(input: {
	readonly showImported: boolean;
	readonly importEntity: ImportProviderEntity;
	readonly onImported: (entityId: EntityId) => void;
}) {
	const [importState, setImportState] = useState(createProviderEntityImportState);
	const importItem = (
		providerId: SandboxProviderId,
		externalId: string,
		entryEventSchemaSlug?: string,
	) => {
		const current = providerEntityImportEntry(importState, providerId, externalId).status;
		if (current === "queued" || current === "importing") {
			return;
		}
		const setEntry = (entry: ProviderEntityImportEntry) =>
			setImportState((entries) =>
				setProviderEntityImportEntry(entries, providerId, externalId, entry),
			);
		setEntry({ status: "importing" });
		void Effect.runPromise(
			input
				.importEntity({ externalId, providerId, entryEventSchemaSlug, onProgress: setEntry })
				.pipe(
					Effect.tap((entry) =>
						Effect.sync(() => {
							if (entry.status === "imported") {
								input.onImported(entry.entityId);
							}
							if (input.showImported || entry.status !== "imported") {
								setEntry(entry);
							}
						}),
					),
				),
		);
	};
	return { importItem, importState };
}

export function PickerSearchBar(props: {
	readonly label: Text;
	readonly query: string;
	readonly onClose: () => void;
	readonly onEnter?: () => void;
	readonly onChange: (query: string) => void;
}) {
	const t = useT();
	const input = useRef<HTMLInputElement>(null);
	const onEnter = props.onEnter;
	useFieldEscape(input, { hasValue: props.query !== "", onClear: () => props.onChange("") });
	return (
		<div className="flex items-center gap-2">
			<div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-surface-2 px-3">
				<AppIcon name="search" className="shrink-0 text-text-muted" />
				<input
					autoFocus
					ref={input}
					type="text"
					value={props.query}
					aria-label={props.label}
					placeholder={t(kernelMessage("common.action.search"))}
					onChange={(event) => props.onChange(event.target.value)}
					className="min-w-0 flex-1 bg-transparent text-body text-text outline-none"
					onKeyDown={
						onEnter === undefined
							? undefined
							: (event) => {
									if (event.key === "Enter") {
										onEnter();
									}
								}
					}
				/>
				{props.query === "" ? null : (
					<button
						type="button"
						onClick={() => props.onChange("")}
						aria-label={t(kernelMessage("ui.search-field.clear"))}
						className="flex size-6 shrink-0 items-center justify-center rounded"
					>
						<AppIcon name="x" className="shrink-0 text-text-muted" />
					</button>
				)}
			</div>
			<Button type="button" variant="ghost" className="md:hidden" onClick={props.onClose}>
				{t(kernelMessage("common.action.cancel"))}
			</Button>
			<IconButton
				size="sm"
				onClick={props.onClose}
				className="max-md:hidden"
				label={t(kernelMessage("common.action.close"))}
			>
				<AppIcon name="x" />
			</IconButton>
		</div>
	);
}

export function ProviderSearchResults(
	props: ReturnType<typeof useProviderEntityImports> &
		(
			| { readonly loadMaterialized: LoadMaterialized }
			| (LibrarySearchResults & { readonly library: LibrarySearchScope })
		) & {
			readonly query: string;
			readonly provider: ProviderSearchSummary;
			readonly pagination: ReturnType<typeof useProviderSearch>;
		},
) {
	const t = useT();
	const { query, pagination } = props;
	const { providerId } = props.provider;
	const providerName = t(props.provider.providerName);
	const library = "library" in props ? props.library : undefined;
	const items = paginationItems(
		pagination.pages,
		(page) => page.items,
		(item) => item.externalId,
	);
	const externalIds = items.map((item) => item.externalId);
	const resolved = useExternalIdLookup<undefined | ReadonlySet<string> | ProviderEntityLinks>({
		externalIds,
		key: JSON.stringify([providerId, library, externalIds]),
		fallback: library === undefined ? new Set<string>() : undefined,
		load: (ids) =>
			"loadMaterialized" in props
				? props.loadMaterialized({ providerId, externalIds: ids })
				: props.loadEntityLinks({ ...props.library, providerId, externalIds: ids }),
	});
	if (pagination.pages.length === 0 || (library === undefined && resolved === undefined)) {
		return pagination.isError ? (
			<PanelFailure
				error={pagination.error}
				onRetry={pagination.retry}
				providerName={providerName}
			/>
		) : (
			<LoadingStatus
				label={t(kernelMessage("client.provider-add.search.searching"))}
				className={library === undefined ? "py-4" : "min-h-32 items-center"}
			/>
		);
	}
	const links = resolved && "get" in resolved ? resolved : undefined;
	const visible =
		library === undefined ? items.filter((item) => !resolved?.has(item.externalId)) : items;
	const entryEvent = links !== undefined && "entryEvent" in props ? props.entryEvent : undefined;
	const error = pagination.errorOperation;
	const retry = library !== undefined && error !== null;
	return (
		<div className={library === undefined ? "contents" : "grid gap-3"}>
			{visible.length === 0 ? (
				<StatusLine
					text={t(
						library === undefined
							? kernelMessage("client.provider-add.no-other-results", { query })
							: kernelMessage("client.provider-add.results.none", { query }),
					)}
				/>
			) : (
				<div className="grid gap-1">
					{visible.map((item) => (
						<ProviderSearchResultRow
							item={item}
							key={item.externalId}
							entryEventLabel={entryEvent?.label}
							linkedEntityId={links?.get(item.externalId)}
							entry={providerEntityImportEntry(props.importState, providerId, item.externalId)}
							onAdd={(withEntryEvent) =>
								props.importItem(
									providerId,
									item.externalId,
									withEntryEvent ? entryEvent?.eventSchemaSlug : undefined,
								)
							}
						/>
					))}
				</div>
			)}
			{pagination.isRefreshing ? (
				<LoadingStatus label={t(kernelMessage("client.provider-add.refreshing"))} />
			) : null}
			{error !== null ? (
				<div className={retry ? "grid justify-items-center gap-2" : undefined}>
					<StatusMessage tone="error" className={retry ? "text-center text-body" : "text-body"}>
						{t(
							error === "append"
								? kernelMessage("client.provider-add.results.more-failed")
								: kernelMessage("client.provider-add.results.refresh-failed"),
						)}
					</StatusMessage>
					{retry ? (
						<Button
							onClick={pagination.retry}
							aria-label={t(kernelMessage("client.provider-add.results.retry-label"))}
						>
							{t(kernelMessage("common.action.try-again"))}
						</Button>
					) : null}
				</div>
			) : null}
			{!retry && pagination.hasNextPage ? (
				<LoadMoreButton
					onClick={pagination.loadMore}
					disabled={pagination.isFetching}
					isFetchingNextPage={pagination.isFetchingNextPage}
					label={t(kernelMessage("client.provider-add.results.load-more"))}
					loadingLabel={t(kernelMessage("client.provider-add.results.loading-more"))}
				/>
			) : null}
		</div>
	);
}

function StatusLine(props: { readonly text: string }) {
	return <p className="text-body text-text-muted">{props.text}</p>;
}

function ProviderSearchSession(props: ProviderSearchSessionProps) {
	return props.provider.searchOptionsSchema === null ? (
		<ProviderSearchForm {...props} />
	) : (
		<ProviderSearchOptions {...props} />
	);
}

function PanelFailure(props: {
	readonly error?: unknown;
	readonly onRetry?: () => void;
	readonly providerName?: string;
}) {
	const t = useT();
	const formatters = useFormatters();
	const copy =
		props.providerName === undefined
			? transportFailure(t)
			: describeSearchFailure(t, formatters, props.error, props.providerName);
	return (
		<LoadErrorState
			title={copy.title}
			detail={copy.detail}
			onRetry={copy.retryable ? props.onRetry : undefined}
		/>
	);
}

function SourceSelect(props: {
	readonly onSelect: (id: SandboxProviderId) => void;
	readonly providers: readonly ProviderSearchSummary[];
	readonly selected: undefined | ProviderSearchSummary;
}) {
	const t = useT();
	if (!props.selected) {
		return null;
	}
	if (props.providers.length === 1) {
		return <span className="text-label text-text-muted">{t(props.selected.providerName)}</span>;
	}
	return (
		<Select
			variant="compact"
			onChange={props.onSelect}
			value={props.selected.providerId}
			label={t(kernelMessage("client.provider-add.provider-label"))}
			choices={props.providers.map((provider) => ({
				value: provider.providerId,
				label: t(provider.providerName),
			}))}
		/>
	);
}

function useExternalIdLookup<A>(input: {
	readonly key: string;
	readonly fallback: A;
	readonly externalIds: readonly string[];
	readonly load: (externalIds: readonly [string, ...string[]]) => Effect.Effect<A, unknown>;
}) {
	const [loaded, setLoaded] = useState<{ readonly value: A; readonly key: string }>();
	const load = useEffectEvent((key: string, isActive: () => boolean) => {
		if (input.externalIds.length === 0) {
			return;
		}
		void Effect.runPromise(
			input.load([input.externalIds[0], ...input.externalIds.slice(1)]).pipe(
				Effect.orElseSucceed(() => input.fallback),
				Effect.tap((value) =>
					Effect.sync(() => {
						if (isActive()) {
							setLoaded({ key, value });
						}
					}),
				),
			),
		);
	});
	useEffect(() => {
		let active = true;
		load(input.key, () => active);
		return () => {
			active = false;
		};
	}, [input.key]);
	if (input.externalIds.length === 0) {
		return input.fallback;
	}
	return loaded?.key === input.key ? loaded.value : undefined;
}

function ProviderSearchOptions(props: ProviderSearchSessionProps) {
	const t = useT();
	const options = useRyotQuery(props.searchOptionsQuery, props.provider.providerId, {
		refreshOnMutation: false,
	});
	if (!options.isSuccess || options.isFetching || options.data === undefined) {
		return (
			<ProviderSearchLayout {...props}>
				{options.isError && !options.isFetching ? (
					<div className="grid gap-2 rounded-lg bg-surface-2 p-3">
						<p className="text-body text-text-muted">
							{t(kernelMessage("client.provider-add.filters.load-failed"))}
						</p>
						<Button
							onClick={options.refetch}
							aria-label={t(kernelMessage("client.provider-add.filters.retry"))}
						>
							{t(kernelMessage("common.action.try-again"))}
						</Button>
					</div>
				) : (
					<LoadingStatus
						className="items-center py-2"
						label={t(kernelMessage("client.provider-add.filters.loading"))}
					/>
				)}
			</ProviderSearchLayout>
		);
	}
	return <ProviderSearchForm {...props} optionsSchema={options.data.schema ?? undefined} />;
}

function ProviderSearchLayout(
	props: ProviderSearchPanelProps & {
		readonly query: string;
		readonly options?: ReactNode;
		readonly onEnter?: () => void;
		readonly children?: ReactNode;
		readonly provider?: ProviderSearchSummary;
		readonly submittedQuery?: string | undefined;
		readonly onQueryChange: (query: string) => void;
	},
) {
	const t = useT();
	const searchKey =
		props.onEnter === undefined ||
		props.query.trim() === "" ||
		props.submittedQuery === props.query.trim()
			? undefined
			: props.query;
	const cancelSearch = useSearchDebounce(searchKey, () => props.onEnter?.());
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="grid gap-3 p-4 pb-3">
				<div className="flex items-center gap-2">
					{props.destination && (
						<IconButton
							label={t(kernelMessage("common.action.back"))}
							onClick={() => props.destination?.onBack(props.query)}
						>
							<AppIcon name="chevron-left" />
						</IconButton>
					)}
					<h2 className="flex-1 text-heading font-semibold">
						{t(kernelMessage("client.provider-add.modal.title"))}
					</h2>
				</div>
				<PickerSearchBar
					query={props.query}
					onClose={props.onClose}
					onChange={props.onQueryChange}
					label={t(kernelMessage("client.provider-add.search.providers"))}
					onEnter={() => {
						cancelSearch();
						props.onEnter?.();
					}}
				/>
				<div className="flex flex-wrap items-center gap-2">
					{props.destination && (
						<Button
							size="sm"
							variant="secondary"
							disabled={!props.destination.onChange}
							onClick={() => props.destination?.onChange?.(props.query)}
						>
							<AppIcon name={props.destination.icon} />
							{props.destination.name}
							{props.destination.onChange && <AppIcon name="chevron-down" />}
						</Button>
					)}
					{Match.value(props.providers).pipe(
						Match.when({ status: "loading" }, () => (
							<LoadingStatus
								className="min-h-32 items-center"
								label={t(kernelMessage("client.provider-add.providers.loading"))}
							/>
						)),
						Match.when({ status: "failed" }, () => <PanelFailure />),
						Match.when({ status: "ready" }, (ready) =>
							ready.providers.length === 0 ? (
								<StatusLine text={t(kernelMessage("client.provider-add.providers.none"))} />
							) : (
								<SourceSelect
									selected={props.provider}
									providers={ready.providers}
									onSelect={props.onSelectProvider}
								/>
							),
						),
						Match.exhaustive,
					)}
					{props.options}
				</div>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
				<div className="grid gap-3">{props.children}</div>
			</div>
			<SheetFooter>
				{props.onCreateCustom && (
					<Button variant="ghost" onClick={() => props.onCreateCustom?.(props.query.trim())}>
						<AppIcon name="plus" />
						{t(kernelMessage("client.provider-add.create-custom"))}
					</Button>
				)}
				<Button onClick={props.onClose}>{t(kernelMessage("common.action.done"))}</Button>
			</SheetFooter>
		</div>
	);
}

function ProviderSearchForm(
	props: ProviderSearchSessionProps & {
		readonly optionsSchema?: undefined | SearchProviderOptionsResponse["schema"];
	},
) {
	const t = useT();
	const providerName = t(props.provider.providerName);
	const [advancedOptionsOpen, setAdvancedOptionsOpen] = useState(false);
	const [submitted, setSubmitted] = useState<ProviderSearchInput>();
	const optionsSchema = props.optionsSchema ?? undefined;
	const optionsForm = useSchemaForm({
		schemas: [optionsSchema],
		onSubmit: (values) => {
			if (props.query.trim() === "") {
				return;
			}
			setAdvancedOptionsOpen(false);
			props.savedOptions.set(props.provider.providerId, values);
			const next = {
				query: props.query.trim(),
				providerId: props.provider.providerId,
				options:
					optionsSchema === undefined
						? undefined
						: nonEmptySearchOptions(toSchemaFormPayload(optionsSchema, values)),
			};
			if (JSON.stringify(next) === JSON.stringify(submitted)) {
				pagination.refetch();
			} else {
				setSubmitted(next);
			}
		},
	});
	useFormSeed(
		optionsForm,
		JSON.stringify(optionsSchema),
		() =>
			props.savedOptions.get(props.provider.providerId) ??
			(optionsSchema === undefined ? {} : initialSchemaFormValues(optionsSchema)),
	);
	useValueChange(props.query, () => setSubmitted(undefined));
	const requestSearch = () => {
		if (props.query.trim() === "") {
			return;
		}
		Effect.runFork(
			Effect.promise(() => optionsForm.handleSubmit()).pipe(
				Effect.tap((errors) =>
					Effect.sync(() => {
						if (errors.length > 0) {
							setAdvancedOptionsOpen(true);
						}
					}),
				),
			),
		);
	};
	const pagination = useProviderSearch(props.search, submitted);

	return (
		<optionsForm.Subscribe selector={(state) => state.values.fields}>
			{(fields) => {
				if (advancedOptionsOpen && optionsSchema) {
					const cancel = () => {
						optionsForm.reset({
							fields:
								props.savedOptions.get(props.provider.providerId) ??
								initialSchemaFormValues(optionsSchema),
						});
						setAdvancedOptionsOpen(false);
					};
					return (
						<>
							<div className="flex items-center gap-2 p-4">
								<IconButton onClick={cancel} label={t(kernelMessage("common.action.back"))}>
									<AppIcon name="chevron-left" />
								</IconButton>
								<h2 className="flex-1 text-heading font-semibold">
									{t(kernelMessage("client.provider-add.advanced"))}
								</h2>
								<span className="text-label text-text-muted">{providerName}</span>
							</div>
							<div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
								<SchemaForm
									form={optionsForm}
									schema={optionsSchema}
									onChange={() => undefined}
									uploadFile={props.uploadFile}
									uploadAsset={props.uploadAsset}
									renderAsset={props.renderAsset}
									onReorder={schemaFormReorderFeedback}
								/>
							</div>
							<SheetFooter>
								<Button
									variant="ghost"
									onClick={() =>
										optionsForm.reset({ fields: initialSchemaFormValues(optionsSchema) })
									}
								>
									{t(kernelMessage("client.provider-add.reset"))}
								</Button>
								<Button
									onClick={() => {
										if (props.query.trim()) {
											requestSearch();
										} else {
											props.savedOptions.set(props.provider.providerId, fields);
											setAdvancedOptionsOpen(false);
										}
									}}
								>
									{t(kernelMessage("client.provider-add.apply"))}
								</Button>
							</SheetFooter>
						</>
					);
				}
				const activeOptionCount =
					optionsSchema === undefined
						? 0
						: Object.keys(toSchemaFormPayload(optionsSchema, fields)).length;
				return (
					<ProviderSearchLayout
						{...props}
						onEnter={requestSearch}
						submittedQuery={submitted?.query}
						options={
							optionsSchema && (
								<Button size="sm" variant="secondary" onClick={() => setAdvancedOptionsOpen(true)}>
									<AppIcon name="sliders-horizontal" />
									{t(kernelMessage("client.provider-add.advanced"))}
									{activeOptionCount > 0 &&
										t(
											kernelMessage("client.provider-add.advanced-count", {
												count: activeOptionCount,
											}),
										)}
								</Button>
							)
						}
					>
						{submitted === undefined ? (
							<EmptyState
								className="py-16"
								icon={<AppIcon size="lg" name="search" />}
								description={t(kernelMessage("client.provider-add.search.hint"))}
								title={t(
									kernelMessage("client.provider-add.search.title", { provider: providerName }),
								)}
							/>
						) : (
							<ProviderSearchResults
								{...props}
								pagination={pagination}
								query={submitted.query}
								library={{
									entitySchemaSlug: props.entitySchemaSlug,
									relationshipSlug: props.relationshipSlug,
									librarySchemaSlug: props.librarySchemaSlug,
								}}
							/>
						)}
					</ProviderSearchLayout>
				);
			}}
		</optionsForm.Subscribe>
	);
}
