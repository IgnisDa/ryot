import { startOfLocalDay } from "@ryot-io/contract/modules/analytics/calendar";
import type { FormPreset } from "@ryot-io/contract/modules/applications/schemas";
import type {
	TrackerDefinition,
	TrackerField,
} from "@ryot-io/contract/modules/applications/trackers";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	DateTimeField,
	DestructiveConfirmation,
	Dialog,
	FieldMessage,
	useDateTimeInput,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { PresetPicker, QuestionList } from "./preset-fields";
import { newRatingRow } from "./ratings-input";
import {
	type AnswerDraft,
	answerSummary,
	formatAnswer,
	isStructuredAnswer,
	ratingNamesFromText,
	type RatingRow,
	ratingRowSummary,
} from "./records-answers";
import { ItemPicker, RecordFailureNotice } from "./records-items";
import { choosePreset, presetAnswers, resolveQuestions } from "./records-presets";
import {
	keepTrackerDraftMutation,
	type TrackerPageData,
	trackerPageQuery,
	type TrackerRecordEntry,
	type TrackerRecordItem,
} from "./records-service";
import type { TrackerDraft } from "./records-storage";
import { type RecordChange, recordFailureMessage, useRecordWrite } from "./records-write";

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
	readonly presets: readonly FormPreset[];
	readonly draft?: undefined | TrackerDraft;
	readonly item?: undefined | TrackerRecordItem;
	readonly entry?: undefined | TrackerRecordEntry;
}) {
	const t = useT();
	const formatters = useFormatters();
	const schedule = useRyotSchedule();
	const keep = useRyotMutation(keepTrackerDraftMutation);
	const { definition } = props;
	const entry = props.entry ?? props.draft?.entry ?? undefined;
	const [baseline] = useState(() => {
		const occurred = entry?.occurredAt ?? new Date(schedule.now()).toISOString();
		const chosen = props.item === undefined ? null : { ...props.item, isNew: false };
		return {
			occurredAt: occurred,
			item: entry === undefined ? chosen : { isNew: false, id: entry.itemId, name: entry.itemName },
		};
	});
	const [initial] = useState<TrackerDraft>(
		() =>
			props.draft ?? {
				edited: {},
				pending: [],
				item: baseline.item,
				entry: entry ?? null,
				trackerId: definition.id,
				occurredAt: baseline.occurredAt,
				entryId: entry?.id ?? createUuid(),
			},
	);
	const { entryId } = initial;
	const latest = useRef(initial);
	const [item, setItem] = useState<null | ItemChoice>(initial.item);
	const [edited, setEdited] = useState(initial.edited);
	const [form, setForm] = useState(initial.form);
	const [showErrors, setShowErrors] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [unsettled, setUnsettled] = useState<ReadonlySet<string>>(() => new Set());
	const occurredAt = useDateTimeInput(initial.occurredAt);
	const remember = (change: Partial<TrackerDraft>) => {
		const next = { ...latest.current, ...change };
		latest.current = next;
		const unchanged =
			next.pending.length === 0 &&
			Object.keys(next.edited).length === 0 &&
			next.occurredAt === baseline.occurredAt &&
			next.item?.id === baseline.item?.id;
		void Effect.runPromise(keep.mutateEffect({ entryId, draft: unchanged ? null : next }));
	};
	const forget = () => void Effect.runPromise(keep.mutateEffect({ entryId, draft: null }));
	const write = useRecordWrite(
		{ trackerId: definition.id, expectedRevision: definition.revision },
		{
			pending: initial.pending,
			onPending: (pending) => remember({ pending }),
			onConfirmed: (confirmed) => {
				const current = latest.current.item;
				if (confirmed.change.kind === "item" && current?.id === confirmed.change.id) {
					const next = { ...current, isNew: false };
					setItem(next);
					remember({ item: next });
				}
			},
		},
	);
	const removal = useRecordWrite({
		trackerId: definition.id,
		expectedRevision: definition.revision,
	});
	const original = entry?.answers ?? {};
	const presets = entry === undefined ? props.presets : [];
	const preset = choosePreset(presets, form);
	const built = presetAnswers(resolveQuestions(definition.fields, preset), original, edited);
	const kept = answerSummary(
		t,
		formatters,
		{ ...definition, fields: definition.fields.filter((field) => field.retired) },
		original,
	);
	const occurredIso = occurredAt.resolution.iso;
	const localDate =
		occurredIso === entry?.occurredAt ? entry.localDate : occurredAt.value.slice(0, 10);
	const chooseItem = (next: null | ItemChoice) => {
		setItem(next);
		remember({ item: next });
	};
	const answer = (field: TrackerField, next: AnswerDraft) => {
		const answers = { ...latest.current.edited, [field.id]: next };
		setEdited(answers);
		remember({ edited: answers });
	};
	const choosePresetForm = (next: null | string) => {
		setForm(next);
		remember({ form: next });
	};
	const settleUploads = (field: TrackerField, next: boolean) =>
		setUnsettled((current) => {
			const updated = new Set(current);
			if (next) {
				updated.add(field.id);
			} else {
				updated.delete(field.id);
			}
			return updated;
		});
	const changeOccurredAt = (next: string) => {
		occurredAt.onChange(next);
		const parsed = Date.parse(next);
		if (!Number.isNaN(parsed)) {
			remember({ occurredAt: new Date(parsed).toISOString() });
		}
	};
	const saved = () => {
		forget();
		props.onSaved();
	};
	const cancel = () => {
		if (latest.current.pending.length === 0) {
			forget();
		}
		props.onClose();
	};
	const save = () => {
		if (
			!write.locked &&
			(item === null || occurredIso === null || built.problems.size > 0 || unsettled.size > 0)
		) {
			setShowErrors(true);
			return;
		}
		if (item === null || occurredIso === null) {
			return;
		}
		write.submit(() => {
			const changes: RecordChange[] = [];
			if (item.isNew) {
				changes.push({ id: item.id, revision: 0, kind: "item", name: item.name });
			}
			changes.push({
				id: entryId,
				kind: "entry",
				itemId: item.id,
				answers: built.answers,
				occurredAt: occurredIso,
				revision: entry?.revision ?? 0,
				...(localDate === undefined ? {} : { localDate }),
				...(preset === null ? {} : { presetId: preset.id }),
			});
			return changes;
		}, saved);
	};
	const remove = () => {
		if (entry !== undefined) {
			removal.submit(
				() => [{ id: entry.id, kind: "delete-entry", revision: entry.revision }],
				saved,
			);
		}
	};
	let saveLabel = t(
		entry === undefined
			? kernelMessage("client.records.entry.log")
			: kernelMessage("common.action.save-changes"),
	);
	if (write.failure?.kind === "unknown") {
		saveLabel = t(kernelMessage("common.action.try-again"));
	}
	const hintField = definition.fields.find(
		(field) => !field.retired && field.id === definition.hintFieldId,
	);
	const previousHint = (field: TrackerField) =>
		item !== null && !item.isNew && occurredIso !== null ? (
			<PreviousHint
				field={field}
				key={item.id}
				itemId={item.id}
				entryId={entry?.id}
				before={occurredIso}
				definition={definition}
			/>
		) : null;
	const hint = hintField === undefined ? null : previousHint(hintField);
	const textSources = definition.fields.flatMap((field) => {
		const value = original[field.id];
		const names =
			field.kind === "text" && typeof value === "string" ? ratingNamesFromText(value) : [];
		return names.length === 0 ? [] : [{ names, field }];
	});
	const notes = Object.fromEntries(
		built.shown.flatMap(({ field }) => {
			if (field.kind !== "ratings") {
				return [];
			}
			const draft = built.drafts[field.id];
			const empty =
				!isStructuredAnswer(draft) || draft.kind !== "ratings" || draft.rows.length === 0;
			return [
				[
					field.id,
					<>
						{field.id === hintField?.id ? null : previousHint(field)}
						{entry !== undefined && empty
							? textSources.map((source) => (
									<RowsImport
										names={source.names}
										key={source.field.id}
										source={formatDisplayText(t, source.field.name)}
										onImport={(rows) => answer(field, { rows, kind: "ratings" })}
									/>
								))
							: null}
					</>,
				],
			];
		}),
	);
	return (
		<Dialog
			onClose={props.onClose}
			placement={props.placement}
			dismissible={!write.pending}
			title={formatDisplayText(t, definition.entryName)}
			closeLabel={t(kernelMessage("common.action.close"))}
			footer={
				<>
					{entry === undefined ? null : (
						<Button
							className="mr-auto"
							variant="dangerGhost"
							onClick={() => setDeleting(true)}
							disabled={write.pending || removal.pending}
						>
							{t(kernelMessage("common.action.delete"))}
						</Button>
					)}
					<Button onClick={cancel} variant="secondary" disabled={write.pending}>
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
					{presets.length > 0 ? (
						<PresetPicker preset={preset} presets={presets} onChange={choosePresetForm} />
					) : null}
					<div className="grid gap-1.5">
						<ItemPicker
							allowNew
							value={item}
							onChange={chooseItem}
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
						onChange={changeOccurredAt}
						label={t(kernelMessage("client.records.entry.occurred-at"))}
					/>
					<QuestionList
						notes={notes}
						onAnswer={answer}
						shown={built.shown}
						drafts={built.drafts}
						showErrors={showErrors}
						problems={built.problems}
						onUnsettledChange={settleUploads}
						hint={hintField === undefined ? undefined : { content: hint, fieldId: hintField.id }}
					/>
				</fieldset>
				{showErrors && unsettled.size > 0 ? (
					<FieldMessage>{t(kernelMessage("client.records.entry.photos-unsettled"))}</FieldMessage>
				) : null}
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
			{deleting && entry !== undefined ? (
				<DestructiveConfirmation
					onConfirm={remove}
					pending={removal.pending}
					onClose={() => setDeleting(false)}
					actionLabel={t(kernelMessage("common.action.delete"))}
					title={t(kernelMessage("client.records.entry.delete.title"))}
					errorMessage={
						removal.failure === null ? undefined : t(recordFailureMessage(removal.failure))
					}
					detail={t(
						kernelMessage("client.records.entry.delete.detail", {
							item: entry.itemName,
							date: new Date(entry.occurredAt),
						}),
					)}
				/>
			) : null}
		</Dialog>
	);
}

function RowsImport(props: {
	readonly source: string;
	readonly names: readonly string[];
	readonly onImport: (rows: readonly RatingRow[]) => void;
}) {
	const t = useT();
	const [reviewing, setReviewing] = useState<null | readonly RatingRow[]>(null);
	if (reviewing === null) {
		return (
			<Button
				size="sm"
				type="button"
				variant="secondary"
				className="justify-self-start"
				onClick={() => setReviewing(props.names.map((name) => newRatingRow(name)))}
			>
				{t(kernelMessage("client.records.ratings.import", { source: props.source }))}
			</Button>
		);
	}
	return (
		<section
			className="grid gap-3 rounded-md border border-border bg-surface-2 p-3"
			aria-label={t(kernelMessage("client.records.ratings.import", { source: props.source }))}
		>
			<p className="text-label text-text-muted">
				{t(kernelMessage("client.records.ratings.import-review", { source: props.source }))}
			</p>
			<ol className="grid list-inside list-decimal gap-0.5 text-body text-text">
				{reviewing.map((row) => (
					<li key={row.id} className="break-words">
						{row.name}
					</li>
				))}
			</ol>
			<div className="flex flex-wrap justify-end gap-2">
				<Button size="sm" type="button" variant="ghost" onClick={() => setReviewing(null)}>
					{t(kernelMessage("common.action.cancel"))}
				</Button>
				<Button size="sm" type="button" onClick={() => props.onImport(reviewing)}>
					{t(kernelMessage("client.records.ratings.import-confirm", { count: props.names.length }))}
				</Button>
			</div>
		</section>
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
	const answer = previous?.answers[props.field.id];
	const order =
		props.field.kind === "ratings" && isStructuredAnswer(answer) && answer.kind === "ratings"
			? answer.rows
			: null;
	const value =
		previous === null || order !== null ? null : formatAnswer(t, formatters, props.field, answer);
	return (
		<div aria-live="polite" className="empty:hidden">
			{previous !== null && (value !== null || order !== null) ? (
				<div role="note" className="flex items-start gap-2.5 rounded-md bg-surface-2 px-3 py-2">
					<AppIcon size="sm" name="history" className="mt-0.5 shrink-0 text-text-muted" />
					<div className="grid min-w-0 gap-0.5">
						<span className="text-label text-text-muted">
							{t(
								kernelMessage("client.records.entry.previous", {
									date: new Date(
										previous.localDate === undefined
											? previous.occurredAt
											: startOfLocalDay(previous.localDate, deviceTimeZone()),
									),
								}),
							)}
						</span>
						{order === null ? (
							<span className="text-body break-words whitespace-pre-wrap text-text">{value}</span>
						) : (
							<ol className="grid list-inside list-decimal gap-0.5 text-body text-text">
								{order.map((row) => (
									<li key={row.id} className="break-words">
										{ratingRowSummary(t, formatters, row)}
									</li>
								))}
							</ol>
						)}
					</div>
				</div>
			) : null}
		</div>
	);
}
