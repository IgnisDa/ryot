import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	Field,
	Notice,
	RowGroup,
	SearchField,
	Skeleton,
	StatusMessage,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { useEffect, useRef, useState } from "react";

import { trackerPageQuery, type TrackerRecordItem } from "./records-service";
import { recordFailureMessage, useRecordWrite } from "./records-write";

const SEARCH_DELAY_MS = 250;
const NAME_LIMIT = 120;

type ItemSelection = TrackerRecordItem & { readonly isNew: boolean };

export const rowButtonClassName =
	"flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left transition-colors duration-100 hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:opacity-50 motion-reduce:transition-none pointer-coarse:min-h-12";

export function useSettledSearch(value: string) {
	const [settled, setSettled] = useState(value.trim());
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value.trim()), SEARCH_DELAY_MS);
		return () => clearTimeout(timer);
	}, [value]);
	return settled;
}

export function RecordFailureNotice(props: {
	readonly onReload: () => void;
	readonly failure: Parameters<typeof recordFailureMessage>[0];
}) {
	const t = useT();
	return (
		<Notice
			tone="danger"
			action={
				props.failure.kind === "changed" ? (
					<Button size="sm" variant="secondary" onClick={props.onReload}>
						{t(kernelMessage("common.action.reload"))}
					</Button>
				) : null
			}
		>
			{t(recordFailureMessage(props.failure))}
		</Notice>
	);
}

export function ItemPicker(props: {
	readonly label: Text;
	readonly allowNew: boolean;
	readonly disabled?: boolean;
	readonly excludeId?: string;
	readonly definition: TrackerDefinition;
	readonly value: null | { readonly name: string };
	readonly onChange: (value: null | ItemSelection) => void;
}) {
	const t = useT();
	const [query, setQuery] = useState("");
	const [naming, setNaming] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	if (props.value !== null) {
		return (
			<div className="grid min-w-0 gap-1.5">
				<span className="text-label font-medium text-text">{props.label}</span>
				<div className="flex min-h-11 items-center gap-3 rounded-md border border-border-strong bg-surface py-1 pr-1 pl-3">
					<span className="min-w-0 flex-1 truncate text-body font-medium text-text">
						{props.value.name}
					</span>
					<Button
						size="sm"
						variant="ghost"
						disabled={props.disabled}
						onClick={() => {
							setQuery("");
							setNaming(false);
							props.onChange(null);
						}}
						aria-label={t(
							kernelMessage("client.records.item.change-label", { field: props.label }),
						)}
					>
						{t(kernelMessage("client.records.item.change"))}
					</Button>
				</div>
			</div>
		);
	}
	return (
		<div className="grid min-w-0 gap-2">
			<span aria-hidden="true" className="text-label font-medium text-text">
				{props.label}
			</span>
			<SearchField
				autoFocus
				value={query}
				inputRef={inputRef}
				label={props.label}
				onChange={setQuery}
				placeholder={t(
					naming
						? kernelMessage("client.records.item.new-placeholder")
						: kernelMessage("client.records.search.placeholder"),
				)}
			/>
			<ItemResults
				{...props}
				query={query}
				onNew={() => {
					setNaming(true);
					inputRef.current?.focus();
				}}
			/>
		</div>
	);
}

export function MergeDialog(props: {
	readonly onClose: () => void;
	readonly onReload: () => void;
	readonly onMerged: () => void;
	readonly item: TrackerRecordItem;
	readonly placement: "sheet" | "center";
	readonly definition: TrackerDefinition;
}) {
	const t = useT();
	const [target, setTarget] = useState<null | ItemSelection>(null);
	const write = useRecordWrite({
		trackerId: props.definition.id,
		expectedRevision: props.definition.revision,
	});
	const merge = () => {
		if (target === null) {
			return;
		}
		write.submit(
			() => [
				{
					kind: "merge",
					into: target.id,
					id: props.item.id,
					intoRevision: target.revision,
					revision: props.item.revision,
				},
			],
			() => props.onMerged(),
		);
	};
	return (
		<Dialog
			onClose={props.onClose}
			placement={props.placement}
			dismissible={!write.pending}
			title={t(kernelMessage("client.records.merge"))}
			closeLabel={t(kernelMessage("common.action.close"))}
			footer={
				<>
					<Button variant="secondary" onClick={props.onClose} disabled={write.pending}>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					<Button
						onClick={merge}
						loading={write.pending}
						disabled={target === null || write.pending || write.failure?.kind === "changed"}
					>
						{t(
							write.failure?.kind === "unknown"
								? kernelMessage("common.action.try-again")
								: kernelMessage("client.records.merge"),
						)}
					</Button>
				</>
			}
		>
			<div className="grid gap-4">
				<ItemPicker
					value={target}
					allowNew={false}
					onChange={setTarget}
					disabled={write.locked}
					excludeId={props.item.id}
					definition={props.definition}
					label={t(kernelMessage("client.records.merge.into"))}
				/>
				{target === null ? null : (
					<Notice tone="warning" icon={<AppIcon name="layers-3" />}>
						{t(
							kernelMessage("client.records.merge.detail", {
								target: target.name,
								source: props.item.name,
							}),
						)}
					</Notice>
				)}
				{write.failure ? (
					<RecordFailureNotice failure={write.failure} onReload={props.onReload} />
				) : null}
			</div>
		</Dialog>
	);
}

export function ItemNameDialog(props: {
	readonly onClose: () => void;
	readonly onReload: () => void;
	readonly placement: "sheet" | "center";
	readonly definition: TrackerDefinition;
	readonly item?: undefined | TrackerRecordItem;
	readonly onSaved: (item: TrackerRecordItem) => void;
}) {
	const t = useT();
	const [id] = useState(() => props.item?.id ?? createUuid());
	const [name, setName] = useState(props.item?.name ?? "");
	const [showError, setShowError] = useState(false);
	const write = useRecordWrite({
		trackerId: props.definition.id,
		expectedRevision: props.definition.revision,
	});
	const trimmed = name.trim();
	const invalid = trimmed === "" || trimmed.length > NAME_LIMIT;
	const revision = props.item?.revision ?? 0;
	const save = () => {
		if (!write.locked && invalid) {
			setShowError(true);
			return;
		}
		write.submit(
			() => [{ id, revision, kind: "item", name: trimmed }],
			(result) =>
				props.onSaved({
					id: result.id,
					name: trimmed,
					revision: result.revision,
					itemTypeId: props.definition.itemTypeId,
				}),
		);
	};
	let error: string | undefined;
	if (showError && invalid) {
		error = t(
			trimmed === ""
				? kernelMessage("client.records.item.name-required")
				: kernelMessage("client.records.text-too-long", { limit: NAME_LIMIT }),
		);
	}
	return (
		<Dialog
			size="sm"
			onClose={props.onClose}
			placement={props.placement}
			dismissible={!write.pending}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={
				props.item === undefined
					? formatDisplayText(t, props.definition.itemName)
					: t(kernelMessage("client.records.item.rename"))
			}
			footer={
				<>
					<Button variant="secondary" onClick={props.onClose} disabled={write.pending}>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					<Button
						onClick={save}
						loading={write.pending}
						disabled={write.pending || write.failure?.kind === "changed"}
					>
						{t(
							write.failure?.kind === "unknown"
								? kernelMessage("common.action.try-again")
								: kernelMessage(
										props.item === undefined ? "common.action.add" : "common.action.save",
									),
						)}
					</Button>
				</>
			}
		>
			<form
				noValidate
				className="grid gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					save();
				}}
			>
				<fieldset disabled={write.locked} className="grid gap-4 border-0 p-0">
					<Field error={error} label={t(kernelMessage("client.records.item.name"))}>
						{(control) => (
							<TextField
								{...control}
								autoFocus
								value={name}
								maxLength={NAME_LIMIT}
								onChange={(event) => setName(event.currentTarget.value)}
							/>
						)}
					</Field>
				</fieldset>
				{write.failure ? (
					<RecordFailureNotice failure={write.failure} onReload={props.onReload} />
				) : null}
			</form>
		</Dialog>
	);
}

function ItemResults(props: {
	readonly query: string;
	readonly allowNew: boolean;
	/** Has the person type the name of a new item. */
	readonly onNew: () => void;
	readonly disabled?: boolean;
	readonly excludeId?: string;
	readonly definition: TrackerDefinition;
	readonly onChange: (value: ItemSelection) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	const [newId] = useState(createUuid);
	const search = useSettledSearch(props.query);
	const result = useRyotQuery(trackerPageQuery, {
		trackerId: props.definition.id,
		...(search === "" ? {} : { search }),
	});
	const items = (result.data?.items ?? []).filter((item) => item.id !== props.excludeId);
	const typed = props.query.trim().slice(0, NAME_LIMIT);
	const exact = items.some((item) => formatters.compareText(item.name, typed) === 0);
	const offerNew = props.allowNew && !exact;
	if (result.isError && result.data === undefined) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: result.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.records.items.load-failed"))}
			</StatusMessage>
		);
	}
	if (result.data === undefined) {
		return (
			<div
				role="status"
				className="grid gap-2"
				aria-label={t(kernelMessage("common.status.loading"))}
			>
				<Skeleton className="h-11 rounded-md" />
				<Skeleton className="h-11 rounded-md" />
			</div>
		);
	}
	const addNew = () => {
		if (typed === "") {
			props.onNew();
			return;
		}
		props.onChange({
			id: newId,
			name: typed,
			revision: 0,
			isNew: true,
			itemTypeId: props.definition.itemTypeId,
		});
	};
	if (items.length === 0 && !offerNew) {
		return (
			<p className="px-1 text-label text-text-muted">
				{t(
					kernelMessage(search === "" ? "client.records.items.none" : "client.records.no-matches"),
				)}
			</p>
		);
	}
	return (
		<RowGroup>
			<ul className="divide-y divide-border">
				{items.map((item) => (
					<li key={item.id}>
						<button
							type="button"
							disabled={props.disabled}
							className={rowButtonClassName}
							onClick={() => props.onChange({ ...item, isNew: false })}
						>
							<span className="min-w-0 flex-1 truncate text-body text-text">{item.name}</span>
						</button>
					</li>
				))}
				{offerNew ? (
					<li>
						<button
							type="button"
							onClick={addNew}
							disabled={props.disabled}
							className={rowButtonClassName}
						>
							<AppIcon name="plus" className="shrink-0 text-accent-text" />
							<span className="min-w-0 flex-1 truncate text-body font-medium text-text">
								{t(
									typed === ""
										? kernelMessage("client.records.item.add-label", {
												name: props.definition.itemName,
											})
										: kernelMessage("client.records.item.add-named", { name: typed }),
								)}
							</span>
						</button>
					</li>
				) : null}
			</ul>
		</RowGroup>
	);
}
