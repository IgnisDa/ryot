import { createUuid } from "@ryot-io/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	collectManagedAssetLocators,
	createRyotQuery,
	ManagedAssetProvider,
	paginationItems,
	type Text,
	useRyot,
	useRyotInfiniteQuery,
	useRyotQuery,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { nextPageCursor, PaginationError, readAllPages } from "@ryot-io/plugin-kit/ryotql";
import { Button, EmptyState, LoadMoreButton, Notice, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { useDeferredValue, useMemo, useRef, useState } from "react";

import type { ExerciseKind } from "../../shared/exercise-kinds";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { equipmentListRecipe, targetListRecipe } from "../../shared/taxonomy-recipes";
import { fitnessRoute } from "../../shared/workout-editor-routes";
import {
	workoutExerciseCollectionOptionsRecipe,
	workoutExercisePickerRecipe,
} from "../../shared/workout-exercise-recipes";
import { useExerciseLabels, useFitnessMessages } from "../messages";
import { joinMeta } from "../workout/format";
import { EditorSheet } from "./editor-sheet";
import {
	emptyFilters,
	type PickerExercise,
	type PickerFilters,
	type PickerSort,
} from "./picker-model";
import { PickerSelectionTray } from "./picker-selection-tray";
import { PickerToolbar, PresetForm } from "./picker-toolbar";
import { usePickerPresets } from "./use-picker-presets";
import { useProviderSearch } from "./use-provider-search";

type ExercisePickerProps = {
	readonly onClose: () => void;
	readonly onApply: (exercises: readonly PickerExercise[]) => void;
	readonly replacement?: {
		readonly name: string;
		readonly title?: Text;
		/** Offers only exercises the person has, without the rest of the free library. */
		readonly ownOnly?: true;
		readonly kind: ExerciseKind;
		readonly description?: Text;
		readonly applyLabel?: string;
		readonly excludeIds?: readonly string[];
	};
};

const pickerOptionsQuery = createRyotQuery(({ client }) => {
	const reference = client.pluginIdentity(PLUGIN_PACKAGE_ID);
	return Effect.gen(function* () {
		const [targets, equipment, collections] = yield* Effect.all([
			readAllPages((after) =>
				client.data.query(
					targetListRecipe({ reference: reference }),
					{},
					{ pages: { targets: { limit: 100, after: after } } },
				),
			),
			readAllPages((after) =>
				client.data.query(
					equipmentListRecipe({ reference: reference }),
					{},
					{ pages: { equipment: { limit: 100, after: after } } },
				),
			),
			readAllPages((after) =>
				client.data.query(
					workoutExerciseCollectionOptionsRecipe,
					{},
					{ pages: { collections: { after: after } } },
				),
			),
		]);
		return { targets: targets.items, equipment: equipment.items, collections: collections.items };
	});
});

const pickerExercisesQuery = createRyotQuery(
	({
		input,
		client,
	}: {
		readonly client: ReturnType<typeof useRyot>;
		readonly input: {
			readonly search: string;
			readonly sort: PickerSort;
			readonly filters: PickerFilters;
			readonly ownOnly: true | undefined;
			readonly after: string | undefined;
		};
	}) =>
		client.data.query(
			workoutExercisePickerRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
			{
				sort: input.sort,
				ownOnly: input.ownOnly,
				search: input.search.trim(),
				kinds: input.filters.kinds.length ? input.filters.kinds : undefined,
				forces: input.filters.forces.length ? input.filters.forces : undefined,
				levels: input.filters.levels.length ? input.filters.levels : undefined,
				targetIds: input.filters.targetIds.length ? input.filters.targetIds : undefined,
				mechanics: input.filters.mechanics.length ? input.filters.mechanics : undefined,
				equipmentIds: input.filters.equipmentIds.length ? input.filters.equipmentIds : undefined,
				collectionIds: input.filters.collectionIds.length ? input.filters.collectionIds : undefined,
			},
			{ pages: { exercises: { after: input.after } } },
		),
);

export function ExercisePicker(props: ExercisePickerProps) {
	const client = useRyot();
	const text = useFitnessMessages();
	const labels = useExerciseLabels();
	const replacement = props.replacement;
	const replacing = replacement !== undefined;
	const options = useRyotQuery(pickerOptionsQuery);
	const presets = usePickerPresets();
	const searchRef = useRef<HTMLInputElement>(null);
	const [filters, setFilters] = useState<PickerFilters>(emptyFilters);
	const [sort, setSort] = useState<PickerSort>("times-performed");
	const [search, setSearch] = useState("");
	const deferredSearch = useDeferredValue(search.trim());
	const [selected, setSelected] = useState<readonly PickerExercise[]>([]);
	const [activePresetId, setActivePresetId] = useState("");
	const [savingPreset, setSavingPreset] = useState(false);
	const [presetName, setPresetName] = useState("");
	const [presetNameError, setPresetNameError] = useState(false);
	const effectiveFilters = useMemo(
		() => (replacement === undefined ? filters : { ...filters, kinds: [replacement.kind] }),
		[filters, replacement],
	);
	const exercises = useRyotInfiniteQuery(
		pickerExercisesQuery,
		{ sort, search: deferredSearch, filters: effectiveFilters, ownOnly: replacement?.ownOnly },
		{
			initialPageParam: undefined,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after: string | undefined) => ({ ...input, after }),
		},
	);
	const exerciseItems = useMemo(
		() =>
			paginationItems(
				exercises.pages,
				(page) => page.items,
				({ id }) => id,
			),
		[exercises.pages],
	);
	const invalidCursor = exercises.error instanceof PaginationError;
	const providerSearch = useProviderSearch({
		text,
		search,
		onCreateRequested: props.onClose,
		replacementKind: replacement?.kind,
		onFound: (found) => {
			if (replacing) {
				const first = found[0];
				if (first !== undefined) {
					setSelected([first]);
				}
			} else {
				setSelected((current) => [
					...current,
					...found.filter(({ id }) => !current.some((exercise) => exercise.id === id)),
				]);
			}
			exercises.refetch();
		},
	});
	const selectedIds = new Set(selected.map(({ id }) => id));

	const clearPreset = () => setActivePresetId("");
	const changeFilter = <Key extends keyof PickerFilters>(key: Key, value: PickerFilters[Key]) => {
		setFilters((current) => ({ ...current, [key]: value }));
		clearPreset();
	};
	const toggleExercise = (exercise: PickerExercise) => {
		if (exercise.kind === null) {
			return;
		}
		setSelected((current) => {
			if (current.some(({ id }) => id === exercise.id)) {
				return current.filter(({ id }) => id !== exercise.id);
			}
			if (replacement !== undefined) {
				return exercise.kind === replacement.kind ? [exercise] : current;
			}
			return [...current, exercise];
		});
	};
	const savePreset = () => {
		const name = presetName.trim();
		if (name === "") {
			setPresetNameError(true);
			return;
		}
		const id = createUuid();
		if (presets.add({ id, name, sort, filters, search: search.trim() })) {
			setPresetNameError(false);
			setActivePresetId(id);
			setPresetName("");
			setSavingPreset(false);
		}
	};
	const applyPreset = (id: string) => {
		setActivePresetId(id);
		const preset = presets.presets.find((candidate) => candidate.id === id);
		if (preset !== undefined) {
			setFilters(preset.filters);
			setSort(preset.sort);
			setSearch(preset.search);
		}
	};
	const deletePreset = () => {
		if (presets.remove(activePresetId)) {
			clearPreset();
		}
	};

	const visibleExercises = exerciseItems.filter(({ id }) => !replacement?.excludeIds?.includes(id));
	const query = search.trim();
	const filtering = Object.values(filters).some((values) => values.length > 0);
	let emptyTitle = text("client.picker.empty");
	let emptyHint: Text | undefined = text("client.picker.empty-hint");
	if (query !== "") {
		emptyTitle = text("client.picker.no-match-search", { search: query });
		emptyHint = filtering ? text("client.picker.no-match-hint") : undefined;
	} else if (filtering) {
		emptyTitle = text("client.picker.no-match-filters");
		emptyHint = text("client.picker.no-match-hint");
	}
	const create = () => {
		props.onClose();
		client.navigation.push({
			...fitnessRoute("/exercises/new"),
			search: { for: "workout", ...(query === "" ? {} : { name: query }) },
		});
	};
	const noMatches =
		!exercises.isPending && !exercises.isError && !invalidCursor && visibleExercises.length === 0;
	return (
		<EditorSheet
			size="lg"
			onClose={props.onClose}
			initialFocusRef={searchRef}
			dismissible={!providerSearch.pending}
			closeLabel={text("client.picker.cancel")}
			title={
				replacing
					? (replacement.title ?? text("client.picker.replace-title", { name: replacement.name }))
					: text("client.editor.add-exercises")
			}
			description={
				replacing
					? (replacement.description ??
						text("client.picker.replace-description", { kind: labels.kind(replacement.kind) }))
					: undefined
			}
			footer={
				<PickerSelectionTray
					selected={selected}
					replacing={replacing}
					onRemove={toggleExercise}
					disabled={providerSearch.pending}
					applyLabel={replacement?.applyLabel}
					onApply={() => {
						props.onApply(selected);
						props.onClose();
					}}
				/>
			}
		>
			<div className="grid gap-3">
				<PickerToolbar
					sort={sort}
					search={search}
					filters={filters}
					searchRef={searchRef}
					options={options.data}
					onFilter={changeFilter}
					presets={presets.presets}
					onApplyPreset={applyPreset}
					onDeletePreset={deletePreset}
					activePresetId={activePresetId}
					canWritePresets={presets.canWrite}
					replacementKind={replacement?.kind}
					onSavePreset={() => setSavingPreset(true)}
					onSort={(value) => {
						setSort(value);
						clearPreset();
					}}
					onSearch={(value) => {
						setSearch(value);
						clearPreset();
					}}
				/>
				{savingPreset ? (
					<PresetForm
						name={presetName}
						onSave={savePreset}
						onName={setPresetName}
						canSave={presets.canWrite}
						nameError={presetNameError}
						onCancel={() => setSavingPreset(false)}
					/>
				) : null}
				{presets.status === "error" ? (
					<Notice
						tone="danger"
						icon={<AppIcon name="circle-alert" />}
						action={
							<Button size="sm" variant="secondary" onClick={presets.reload}>
								{text("common.action.try-again")}
							</Button>
						}
					>
						{text("client.presets.read-failed")}
					</Notice>
				) : null}
				{presets.writeError ? (
					<Notice
						tone="danger"
						icon={<AppIcon name="circle-alert" />}
						action={
							<Button size="sm" variant="secondary" onClick={presets.retryWrite}>
								{text("common.action.try-again")}
							</Button>
						}
					>
						{text("client.presets.write-failed")}
					</Notice>
				) : null}
				{options.isError ? (
					<Notice
						tone="danger"
						icon={<AppIcon name="circle-alert" />}
						action={
							<Button size="sm" variant="secondary" onClick={options.refetch}>
								{text("common.action.try-again")}
							</Button>
						}
					>
						{text("client.picker.filters-failed")}
					</Notice>
				) : null}
				{providerSearch.notice ? (
					<Notice tone="info" icon={<AppIcon name="info" />}>
						{providerSearch.notice}
					</Notice>
				) : null}
				{providerSearch.failed ? (
					<Notice
						tone="danger"
						icon={<AppIcon name="circle-alert" />}
						action={
							<Button
								size="sm"
								variant="secondary"
								onClick={providerSearch.open}
								disabled={providerSearch.pending}
							>
								{text("common.action.try-again")}
							</Button>
						}
					>
						{text("client.picker.provider-failed")}
					</Notice>
				) : null}
				<ManagedAssetProvider
					assets={collectManagedAssetLocators(visibleExercises.map(({ images }) => images?.[0]))}
				>
					<div role="region" className="grid" aria-label={text("client.picker.library")}>
						{exercises.isPending && exerciseItems.length === 0 ? (
							<div role="status" className="grid gap-2" aria-label={text("client.picker.loading")}>
								{[0, 1, 2].map((index) => (
									<Skeleton key={index} className="h-14" />
								))}
							</div>
						) : null}
						{exercises.isError && !invalidCursor ? (
							<Notice
								tone="danger"
								icon={<AppIcon name="circle-alert" />}
								action={
									<Button size="sm" variant="secondary" onClick={exercises.retry}>
										{text("common.action.try-again")}
									</Button>
								}
							>
								{text("client.picker.load-failed")}
							</Notice>
						) : null}
						{noMatches ? (
							<EmptyState
								title={emptyTitle}
								description={emptyHint}
								icon={<AppIcon size="lg" name="search-x" />}
								action={
									replacing ? undefined : (
										<Button onClick={create} disabled={providerSearch.pending}>
											<AppIcon name="plus" />
											{query === ""
												? text("client.picker.create")
												: text("client.picker.create-named", { name: query })}
										</Button>
									)
								}
							/>
						) : null}
						{visibleExercises.map((exercise) => (
							<ExerciseOption
								key={exercise.id}
								exercise={exercise}
								replacing={replacing}
								selected={selectedIds.has(exercise.id)}
								onToggle={() => toggleExercise(exercise)}
								disabled={
									exercise.kind === null ||
									(replacement !== undefined && exercise.kind !== replacement.kind)
								}
							/>
						))}
						<div className="grid gap-2 pt-3.5">
							{exercises.hasNextPage && !invalidCursor && !exercises.isError ? (
								<LoadMoreButton
									variant="ghost"
									disabled={exercises.isFetching}
									onClick={exercises.fetchNextPage}
									label={text("client.picker.show-more")}
									isFetchingNextPage={exercises.isFetchingNextPage}
								/>
							) : null}
							<Button
								variant="outline"
								onClick={providerSearch.open}
								disabled={providerSearch.pending}
							>
								{providerSearch.pending ? (
									text("client.picker.searching")
								) : (
									<>
										<AppIcon name="external-link" />
										{text("client.picker.add-from-provider")}
									</>
								)}
							</Button>
						</div>
					</div>
				</ManagedAssetProvider>
			</div>
		</EditorSheet>
	);
}

function ExerciseOption(props: {
	readonly selected: boolean;
	readonly disabled: boolean;
	readonly replacing: boolean;
	readonly onToggle: () => void;
	readonly exercise: PickerExercise;
}) {
	const labels = useExerciseLabels();
	const t = useT();
	const meta = joinMeta(t, [
		labels.kind(props.exercise.kind),
		...props.exercise.targets.items.map(({ name }) => name),
		...props.exercise.equipment.items.map(({ name }) => name),
	]);
	return (
		<button
			type="button"
			onClick={props.onToggle}
			disabled={props.disabled}
			aria-checked={props.selected}
			aria-label={props.exercise.name}
			role={props.replacing ? "radio" : "checkbox"}
			className={clsx(
				"flex min-h-16 w-full items-center gap-3 border-b border-border px-1 py-2 text-left hover:bg-hover disabled:opacity-50",
				props.selected && "bg-brand-soft",
			)}
		>
			<AssetArtWell
				className="size-11 shrink-0"
				monogram={props.exercise.name}
				asset={props.exercise.images?.[0]}
			/>
			<span className="min-w-0 flex-1">
				<span className="block font-semibold text-text [overflow-wrap:anywhere]">
					{props.exercise.name}
				</span>
				<span className="block text-label text-text-muted">{meta}</span>
			</span>
			<span
				aria-hidden="true"
				className={clsx(
					"grid size-5.5 shrink-0 place-items-center border-[1.5px]",
					props.replacing ? "rounded-full" : "rounded-sm",
					props.selected ? "border-brand bg-brand text-surface" : "border-border-strong",
				)}
			>
				{props.selected ? <AppIcon size="sm" name="check" /> : null}
			</span>
		</button>
	);
}
