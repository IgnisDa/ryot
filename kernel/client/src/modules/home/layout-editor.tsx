import type {
	ApplicationArrangement,
	ApplicationDestination,
	HomeLayout,
} from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	IconButton,
	Notice,
	RadioGroup,
	ReorderableList,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import clsx from "clsx";
import { Effect } from "effect";
import { type ReactNode, type RefObject, useRef, useState } from "react";

import { editLayoutMutation } from "#/modules/applications/service";
import { impactHaptic, selectionHaptic } from "#/modules/device/haptics";
import { groupByTracker } from "#/modules/shell/navigation-editor/draft";
import { isNavigationConflict } from "#/modules/shell/navigation-editor/service";

import {
	HOME_MODES,
	HOME_SECTIONS,
	homeLayout,
	type HomeList,
	type HomeMode,
	type HomeSection,
	listCandidates,
	listedDestinations,
	presetSections,
	SUMMARY_LIMIT,
	withListed,
} from "./layout";

type Arrangement = typeof ApplicationArrangement.Type;

type Row = { readonly key: string; readonly icon: string; readonly name: string };

const ROW_HEIGHT = 56;

const sectionLabels = {
	pages: kernelMessage("client.home.pages"),
	actions: kernelMessage("client.home.pinned"),
	shortcuts: kernelMessage("client.home.shortcuts"),
	summaries: kernelMessage("client.home.summaries"),
} satisfies Record<HomeSection, Message>;

const sectionIcons = {
	pages: "grid",
	shortcuts: "zap",
	summaries: "clock",
	actions: "bookmark",
} satisfies Record<HomeSection, string>;

const modeLabels = {
	empty: kernelMessage("client.home.layout.empty"),
	focused: kernelMessage("client.home.layout.focused"),
	journal: kernelMessage("client.home.layout.journal"),
} satisfies Record<HomeMode, Message>;

const modeDescriptions = {
	empty: kernelMessage("client.home.layout.empty.description"),
	focused: kernelMessage("client.home.layout.focused.description"),
	journal: kernelMessage("client.home.layout.journal.description"),
} satisfies Record<HomeMode, Message>;

const move = <T,>(items: readonly T[], from: number, to: number) => {
	const next = [...items];
	const [item] = next.splice(from, 1);
	if (item !== undefined) {
		next.splice(to, 0, item);
	}
	return next;
};

export function HomeLayoutEditor(props: {
	readonly compact: boolean;
	readonly readOnly: boolean;
	readonly reload: () => void;
	readonly onClose: () => void;
	readonly arrangement: Arrangement;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const { arrangement } = props;
	const saved = homeLayout(arrangement);
	const [draft, setDraft] = useState(saved);
	const edit = useLayoutEdit(arrangement, props.reload);
	const changed = JSON.stringify(draft) !== JSON.stringify(saved);
	const rowsOf = (list: HomeList) =>
		listedDestinations(arrangement, draft, list).map((destination) => ({
			key: destination.key,
			icon: destination.icon,
			name: formatDisplayText(t, destination.name),
		}));
	const setRows = (list: HomeList, keys: readonly string[]) =>
		setDraft(withListed(arrangement, draft, list, keys));
	const listEditor = (section: HomeSection) => {
		if (section === "shortcuts") {
			return null;
		}
		const rows = rowsOf(section);
		const keys = rows.map(({ key }) => key);
		const reorder = (from: number, to: number) => setRows(section, move(keys, from, to));
		const label = t(sectionLabels[section]);
		if (section === "actions") {
			return rows.length < 2 ? null : (
				<EditorBlock key={section} title={label}>
					<ArrangedRows rows={rows} label={label} onReorder={reorder} />
				</EditorBlock>
			);
		}
		const chosen = new Set(keys);
		const candidates = listCandidates(arrangement, section).filter(({ key }) => !chosen.has(key));
		const { others, trackers } = groupByTracker(candidates);
		const full = section === "summaries" && rows.length >= SUMMARY_LIMIT;
		let adding: ReactNode = null;
		if (full) {
			adding = (
				<p className="px-1 text-label text-text-muted">
					{t(kernelMessage("client.home.layout.latest.full", { count: SUMMARY_LIMIT }))}
				</p>
			);
		} else if (candidates.length > 0) {
			adding = (
				<AddRows
					destinations={[...trackers, ...others]}
					onAdd={(key) => setRows(section, [...keys, key])}
					label={t(
						kernelMessage(
							section === "pages" ? "client.home.layout.add-page" : "client.home.layout.add-latest",
						),
					)}
				/>
			);
		}
		return (
			<EditorBlock
				key={section}
				title={label}
				action={
					draft[section] === null ? null : (
						<Button
							size="sm"
							variant="ghost"
							onClick={() => setDraft({ ...draft, [section]: null })}
						>
							{t(kernelMessage("client.home.layout.use-suggested"))}
						</Button>
					)
				}
			>
				<ArrangedRows
					rows={rows}
					label={label}
					onReorder={reorder}
					onRemove={(key) =>
						setRows(
							section,
							keys.filter((candidate) => candidate !== key),
						)
					}
					empty={t(
						kernelMessage(
							section === "pages"
								? "client.home.layout.pages.none"
								: "client.home.layout.latest.none",
						),
					)}
				/>
				{adding}
			</EditorBlock>
		);
	};
	return (
		<Dialog
			onClose={props.onClose}
			dismissible={!edit.pending}
			triggerRef={props.triggerRef}
			placement={props.compact ? "sheet" : "center"}
			title={t(kernelMessage("client.home.customize"))}
			closeLabel={t(kernelMessage("common.action.close"))}
			footer={
				<>
					<Button variant="secondary" onClick={props.onClose} disabled={edit.pending}>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					<Button
						loading={edit.pending}
						onClick={() => edit.save(draft, props.onClose)}
						disabled={edit.pending || props.readOnly || !changed}
					>
						{t(kernelMessage("common.action.save"))}
					</Button>
				</>
			}
		>
			<fieldset disabled={edit.pending} className="grid min-w-0 gap-6 border-0 p-0">
				{edit.failure === null ? null : <Notice tone="danger">{t(edit.failure)}</Notice>}
				<ModeChoice
					value={draft.mode}
					onChange={(mode) => setDraft({ ...draft, mode, sections: presetSections(mode) })}
				/>
				{draft.mode === "empty" ? null : (
					<>
						<SectionsEditor
							sections={draft.sections}
							onChange={(sections) => setDraft({ ...draft, sections })}
						/>
						{draft.sections.map(listEditor)}
					</>
				)}
			</fieldset>
		</Dialog>
	);
}

function EditorBlock(props: {
	readonly title: Text;
	readonly action?: ReactNode;
	readonly children: ReactNode;
}) {
	return (
		<section className="grid gap-2">
			<div className="flex min-h-8 items-center justify-between gap-3 px-1">
				<h3 className="text-label font-semibold text-text-muted">{props.title}</h3>
				{props.action}
			</div>
			{props.children}
		</section>
	);
}

function AddRow(props: { readonly row: Row; readonly onAdd: () => void }) {
	const t = useT();
	return (
		<li className="flex h-14 items-center gap-3 pr-2 pl-4">
			<AppIcon name={props.row.icon} className="shrink-0 text-text-subtle" />
			<span className="min-w-0 flex-1 truncate text-body text-text-muted">{props.row.name}</span>
			<IconButton
				onClick={props.onAdd}
				label={t(kernelMessage("client.home.layout.add-label", { name: props.row.name }))}
			>
				<AppIcon name="plus" className="text-accent-text" />
			</IconButton>
		</li>
	);
}

function ModePreview(props: { readonly mode: HomeMode }) {
	const bar = "rounded-sm bg-surface-3";
	return (
		<span
			aria-hidden="true"
			className={clsx(
				"grid h-16 content-start gap-1 rounded-md border bg-raised p-1.5",
				props.mode === "empty" ? "border-dashed border-border-emphasis" : "border-border",
			)}
		>
			{props.mode === "empty" ? null : (
				<>
					<span className="h-2.5 rounded-sm bg-accent-soft" />
					<span className="h-2.5 rounded-sm bg-accent-soft" />
				</>
			)}
			{props.mode === "journal" ? (
				<>
					<span className="grid grid-cols-2 gap-1">
						<span className={clsx("h-3.5", bar)} />
						<span className={clsx("h-3.5", bar)} />
					</span>
					<span className="grid grid-cols-3 gap-1">
						<span className={clsx("h-2", bar)} />
						<span className={clsx("h-2", bar)} />
						<span className={clsx("h-2", bar)} />
					</span>
				</>
			) : null}
		</span>
	);
}

function AddRows(props: {
	readonly label: Text;
	readonly onAdd: (key: string) => void;
	readonly destinations: readonly ApplicationDestination[];
}) {
	const t = useT();
	return (
		<Disclosure className="grid gap-2">
			<DisclosureTrigger
				variant="inline"
				className="self-start px-1 text-label font-semibold text-text-muted transition-colors duration-100 hover:text-text motion-reduce:transition-none"
			>
				{props.label}
			</DisclosureTrigger>
			<DisclosurePanel>
				<ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-raised">
					{props.destinations.map((destination) => (
						<AddRow
							key={destination.key}
							onAdd={() => props.onAdd(destination.key)}
							row={{
								key: destination.key,
								icon: destination.icon,
								name: formatDisplayText(t, destination.name),
							}}
						/>
					))}
				</ul>
			</DisclosurePanel>
		</Disclosure>
	);
}

function ModeChoice(props: {
	readonly value: HomeMode;
	readonly onChange: (mode: HomeMode) => void;
}) {
	const t = useT();
	const label = t(kernelMessage("client.home.layout.mode"));
	return (
		<EditorBlock title={label}>
			<RadioGroup
				label={label}
				value={props.value}
				onChange={props.onChange}
				className="grid grid-cols-3 gap-2"
				options={HOME_MODES.map((mode) => ({ value: mode, label: t(modeLabels[mode]) }))}
				renderOption={(option, selected) => ({
					content: (
						<>
							<ModePreview mode={option.value} />
							<span className="truncate px-0.5 text-body font-medium text-text">
								{option.label}
							</span>
						</>
					),
					className: clsx(
						"grid min-w-0 gap-2 rounded-lg border p-2 text-left transition-colors duration-100 hover:bg-hover disabled:opacity-50 motion-reduce:transition-none",
						selected ? "border-accent-border bg-accent-soft" : "border-border-card bg-surface",
					),
				})}
			/>
			<p className="px-1 text-label text-text-muted">{t(modeDescriptions[props.value])}</p>
		</EditorBlock>
	);
}

function SectionsEditor(props: {
	readonly sections: readonly HomeSection[];
	readonly onChange: (sections: readonly HomeSection[]) => void;
}) {
	const t = useT();
	const label = t(kernelMessage("client.home.layout.sections"));
	const row = (section: HomeSection): Row => ({
		key: section,
		icon: sectionIcons[section],
		name: t(sectionLabels[section]),
	});
	const hidden = HOME_SECTIONS.filter((section) => !props.sections.includes(section));
	return (
		<EditorBlock title={label}>
			<ArrangedRows
				label={label}
				rows={props.sections.map(row)}
				empty={t(kernelMessage("client.home.layout.sections.none"))}
				onReorder={(from, to) => props.onChange(move(props.sections, from, to))}
				onRemove={(key) => props.onChange(props.sections.filter((section) => section !== key))}
			/>
			{hidden.length === 0 ? null : (
				<ul
					aria-label={t(kernelMessage("client.home.layout.hidden"))}
					className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-raised"
				>
					{hidden.map((section) => (
						<AddRow
							key={section}
							row={row(section)}
							onAdd={() => props.onChange([...props.sections, section])}
						/>
					))}
				</ul>
			)}
		</EditorBlock>
	);
}

function useLayoutEdit(arrangement: Arrangement, reload: () => void) {
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(editLayoutMutation);
	const unconfirmed = useRef<null | {
		readonly key: string;
		readonly submission: { readonly submittedAt: string; readonly idempotencyKey: string };
	}>(null);
	const [failure, setFailure] = useState<null | Message>(null);
	const save = (layout: HomeLayout, onSaved: () => void) => {
		const expectedRevision = arrangement.revision;
		const attempt = JSON.stringify([expectedRevision, layout]);
		if (unconfirmed.current?.key !== attempt) {
			unconfirmed.current = {
				key: attempt,
				submission: {
					idempotencyKey: createUuid(),
					submittedAt: new Date(schedule.now()).toISOString(),
				},
			};
		}
		setFailure(null);
		void Effect.runPromise(
			mutation.mutateEffect({ layout, expectedRevision, ...unconfirmed.current.submission }).pipe(
				Effect.match({
					onSuccess: () => {
						unconfirmed.current = null;
						onSaved();
					},
					onFailure: (error) => {
						const changed = isNavigationConflict(error);
						if (changed) {
							unconfirmed.current = null;
							reload();
						}
						setFailure(kernelMessage(changed ? "client.home.changed" : "client.home.edit-failed"));
					},
				}),
			),
		);
	};
	return { save, failure, pending: mutation.isPending };
}

function ArrangedRows(props: {
	readonly label: Text;
	readonly empty?: Text;
	readonly rows: readonly Row[];
	readonly onRemove?: (key: string) => void;
	readonly onReorder: (from: number, to: number) => void;
}) {
	const t = useT();
	const { onRemove } = props;
	if (props.rows.length === 0) {
		return <p className="px-1 text-label text-text-muted">{props.empty}</p>;
	}
	return (
		<div className="overflow-hidden rounded-lg border border-border bg-raised">
			<ReorderableList
				items={props.rows}
				label={props.label}
				itemHeight={ROW_HEIGHT}
				itemKey={(row) => row.key}
				onReorder={props.onReorder}
				itemLabel={(row) => row.name}
				onPickUp={() => Effect.runFork(impactHaptic)}
				onDrop={() => Effect.runFork(selectionHaptic)}
				renderItem={({ item, index, handle }) => (
					<div
						className={clsx(
							"flex h-14 items-center gap-3 bg-raised pr-2 pl-1",
							index < props.rows.length - 1 && "border-b border-border",
						)}
					>
						{handle}
						<AppIcon name={item.icon} className="shrink-0 text-text-muted" />
						<span className="min-w-0 flex-1 truncate text-body font-medium text-text">
							{item.name}
						</span>
						{onRemove === undefined ? null : (
							<IconButton
								onClick={() => onRemove(item.key)}
								label={t(kernelMessage("client.home.layout.remove-label", { name: item.name }))}
							>
								<AppIcon name="minus" className="text-text-muted" />
							</IconButton>
						)}
					</div>
				)}
			/>
		</div>
	);
}
