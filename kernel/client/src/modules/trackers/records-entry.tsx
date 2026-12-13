import type {
	TrackerDefinition,
	TrackerField,
} from "@ryot-io/contract/modules/applications/trackers";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	DateTimeField,
	Dialog,
	FieldMessage,
	useDateTimeInput,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { useState } from "react";

import {
	type AnswerDraft,
	answerDraft,
	answerProblems,
	answerSummary,
	buildAnswers,
	formatAnswer,
} from "./records-answers";
import { AnswerControl } from "./records-fields";
import { ItemPicker, RecordFailureNotice } from "./records-items";
import {
	type TrackerPageData,
	trackerPageQuery,
	type TrackerRecordEntry,
	type TrackerRecordItem,
} from "./records-service";
import { type RecordChange, useRecordWrite } from "./records-write";

type ItemChoice = { readonly isNew: boolean } & Pick<TrackerRecordItem, "id" | "name">;

export function AnswerList(props: {
	readonly answers: ReadonlyArray<{
		readonly id: string;
		readonly name: string;
		readonly value: string;
	}>;
}) {
	return (
		<dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 text-label">
			{props.answers.map((answer) => (
				<div key={answer.id} className="contents">
					<dt className="max-w-40 truncate text-text-muted">{answer.name}</dt>
					<dd className="min-w-0 break-words whitespace-pre-wrap text-text">{answer.value}</dd>
				</div>
			))}
		</dl>
	);
}

export function EntryForm(props: {
	readonly onClose: () => void;
	readonly onSaved: () => void;
	readonly onReload: () => void;
	readonly placement: "sheet" | "center";
	readonly definition: TrackerDefinition;
	readonly item?: undefined | TrackerRecordItem;
	readonly entry?: undefined | TrackerRecordEntry;
}) {
	const t = useT();
	const formatters = useFormatters();
	const schedule = useRyotSchedule();
	const { entry, definition } = props;
	const [entryId] = useState(() => entry?.id ?? createUuid());
	const [openedAt] = useState(() => new Date(schedule.now()).toISOString());
	const [item, setItem] = useState<null | ItemChoice>(() => {
		if (entry !== undefined) {
			return { isNew: false, id: entry.itemId, name: entry.itemName };
		}
		return props.item === undefined ? null : { ...props.item, isNew: false };
	});
	const [edited, setEdited] = useState<Readonly<Record<string, AnswerDraft>>>({});
	const [showErrors, setShowErrors] = useState(false);
	const occurredAt = useDateTimeInput(entry?.occurredAt ?? openedAt);
	const write = useRecordWrite({ trackerId: definition.id, expectedRevision: definition.revision });
	const original = entry?.answers ?? {};
	const active = definition.fields.filter((field) => !field.retired);
	const kept = answerSummary(
		t,
		formatters,
		{ ...definition, fields: definition.fields.filter((field) => field.retired) },
		original,
	);
	const built = buildAnswers(definition.fields, original, edited);
	const occurredIso = occurredAt.resolution.iso;
	const draftOf = (field: TrackerField) =>
		Object.hasOwn(edited, field.id) ? edited[field.id] : answerDraft(field, original[field.id]);
	const save = () => {
		if (!write.locked && (item === null || occurredIso === null || built.problems.size > 0)) {
			setShowErrors(true);
			return;
		}
		if (item === null || occurredIso === null) {
			return;
		}
		write.submit(() => {
			const changes: RecordChange[] = [];
			if (item.isNew) {
				changes.push({
					onDone: () => setItem({ ...item, isNew: false }),
					change: { id: item.id, revision: 0, kind: "item", name: item.name },
				});
			}
			changes.push({
				change: {
					id: entryId,
					kind: "entry",
					itemId: item.id,
					answers: built.answers,
					occurredAt: occurredIso,
					revision: entry?.revision ?? 0,
				},
			});
			return changes;
		}, props.onSaved);
	};
	let saveLabel = t(
		entry === undefined
			? kernelMessage("client.records.entry.log")
			: kernelMessage("common.action.save-changes"),
	);
	if (write.failure?.kind === "unknown") {
		saveLabel = t(kernelMessage("common.action.try-again"));
	}
	const hintField = active.find((field) => field.id === definition.hintFieldId);
	const hint =
		hintField !== undefined && item !== null && !item.isNew && occurredIso !== null ? (
			<PreviousHint
				key={item.id}
				itemId={item.id}
				field={hintField}
				entryId={entry?.id}
				before={occurredIso}
				definition={definition}
			/>
		) : null;
	return (
		<Dialog
			onClose={props.onClose}
			placement={props.placement}
			dismissible={!write.pending}
			title={formatDisplayText(t, definition.entryName)}
			closeLabel={t(kernelMessage("common.action.close"))}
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
						{saveLabel}
					</Button>
				</>
			}
		>
			<form
				noValidate
				className="grid gap-5"
				onSubmit={(event) => {
					event.preventDefault();
					save();
				}}
			>
				<fieldset disabled={write.locked} className="grid gap-5 border-0 p-0">
					<div className="grid gap-1.5">
						<ItemPicker
							allowNew
							value={item}
							onChange={setItem}
							disabled={write.locked}
							definition={definition}
							label={formatDisplayText(t, definition.itemName)}
						/>
						{showErrors && item === null ? (
							<FieldMessage>{t(kernelMessage("client.records.entry.item-required"))}</FieldMessage>
						) : null}
					</div>
					<DateTimeField
						{...occurredAt}
						showError={showErrors}
						label={t(kernelMessage("client.records.entry.occurred-at"))}
					/>
					{active.map((field) => {
						const problem = built.problems.get(field.id);
						return (
							<AnswerControl
								field={field}
								key={field.id}
								draft={draftOf(field)}
								before={field === hintField ? hint : undefined}
								onChange={(draft) => setEdited((current) => ({ ...current, [field.id]: draft }))}
								error={
									showErrors && problem !== undefined
										? t(answerProblems[problem](field))
										: undefined
								}
							/>
						);
					})}
				</fieldset>
				{kept.length > 0 ? (
					<section className="grid gap-2 border-t border-border pt-4">
						<h3 className="text-label font-semibold text-text-muted">
							{t(kernelMessage("client.records.entry.kept-answers"))}
						</h3>
						<AnswerList answers={kept} />
					</section>
				) : null}
				{write.failure ? (
					<RecordFailureNotice failure={write.failure} onReload={props.onReload} />
				) : null}
			</form>
		</Dialog>
	);
}

function PreviousHint(props: {
	readonly itemId: string;
	readonly before: string;
	readonly field: TrackerField;
	readonly entryId: string | undefined;
	readonly definition: TrackerDefinition;
}) {
	const t = useT();
	const formatters = useFormatters();
	const result = useRyotQuery(trackerPageQuery, {
		itemId: props.itemId,
		before: props.before,
		trackerId: props.definition.id,
		...(props.entryId === undefined ? {} : { entryId: props.entryId }),
	});
	const [shown, setShown] = useState<undefined | TrackerPageData>(undefined);
	if (result.data !== undefined && result.data !== shown) {
		setShown(result.data);
	}
	const previous = (result.data ?? shown)?.previous ?? null;
	const value =
		previous === null
			? null
			: formatAnswer(t, formatters, props.field, previous.answers[props.field.id]);
	return (
		<div aria-live="polite" className="empty:hidden">
			{previous !== null && value !== null ? (
				<div role="note" className="flex items-start gap-2.5 rounded-md bg-surface-2 px-3 py-2">
					<AppIcon size="sm" name="history" className="mt-0.5 shrink-0 text-text-muted" />
					<div className="grid min-w-0 gap-0.5">
						<span className="text-label text-text-muted">
							{t(
								kernelMessage("client.records.entry.previous", {
									date: new Date(previous.occurredAt),
								}),
							)}
						</span>
						<span className="text-body break-words whitespace-pre-wrap text-text">{value}</span>
					</div>
				</div>
			) : null}
		</div>
	);
}
