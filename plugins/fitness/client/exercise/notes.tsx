import {
	createRyotBackgroundSubmission,
	useBackgroundSubmission,
	useFormatters,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import type { RatingScale } from "@ryot-io/plugin-kit/schema";
import {
	Button,
	Card,
	DestructiveConfirmation,
	RatingInput,
	RatingValue,
	StatusMessage,
	TextArea,
	useRatingDraft,
} from "@ryot-io/plugin-ui-sdk";
import { useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import clsx from "clsx";
import { type RefObject, useEffect, useId, useRef, useState } from "react";

import type { ExerciseDetails } from "../../shared/exercise-details-recipes";
import {
	ExerciseNoteCreateInput,
	ExerciseNoteDeleteInput,
	exerciseNoteOperationSlugs,
	ExerciseNoteUpdateInput,
} from "../../shared/exercise-note-operations";
import { catalogMessage } from "../../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { type FitnessText, useFitnessMessages } from "../messages";
import { formatShortDate, joinMeta } from "../workout/format";
import type { WorkoutNote } from "./details-model";
import { cardHeadingClass, sectionHeadingClass } from "./styles";

type Note = ExerciseDetails["notes"][number];

const createNote = createRyotBackgroundSubmission({
	packageId: PLUGIN_PACKAGE_ID,
	input: ({ input }) => input.note,
	inputSchema: ExerciseNoteCreateInput,
	slug: exerciseNoteOperationSlugs.create,
	label: (_input: { readonly note: ExerciseNoteCreateInput }) =>
		catalogMessage("client.exercise.notes.saved"),
});

const updateNote = createRyotBackgroundSubmission({
	packageId: PLUGIN_PACKAGE_ID,
	input: ({ input }) => input.note,
	inputSchema: ExerciseNoteUpdateInput,
	slug: exerciseNoteOperationSlugs.update,
	label: (_input: { readonly note: ExerciseNoteUpdateInput }) =>
		catalogMessage("client.exercise.notes.updated"),
});

const deleteNote = createRyotBackgroundSubmission({
	packageId: PLUGIN_PACKAGE_ID,
	input: ({ input }) => input.note,
	inputSchema: ExerciseNoteDeleteInput,
	slug: exerciseNoteOperationSlugs.delete,
	label: (_input: { readonly note: ExerciseNoteDeleteInput }) =>
		catalogMessage("client.exercise.notes.deleted"),
});

const failureMessage = (text: FitnessText, error: null | Error, action: "save" | "delete") =>
	error === null ? undefined : text("client.exercise.notes.failure", { action });

export function NotesSection(props: {
	readonly exerciseId: string;
	readonly focusRequest: number;
	readonly ratingScale: RatingScale;
	readonly notes: ExerciseDetails["notes"];
	readonly workoutNotes: readonly WorkoutNote[];
}) {
	const text = useFitnessMessages();
	const [composerKey, setComposerKey] = useState(0);
	return (
		<Card padding="lg">
			<section
				className="flex min-w-0 flex-col gap-4 font-ui"
				aria-label={text("client.exercise.notes.title")}
			>
				<h2 className={sectionHeadingClass}>{text("client.exercise.notes.title")}</h2>
				<NoteComposer
					key={composerKey}
					exerciseId={props.exerciseId}
					ratingScale={props.ratingScale}
					focusRequest={props.focusRequest}
					onSaved={() => setComposerKey((key) => key + 1)}
				/>
				{props.notes.length === 0 ? null : (
					<ul className="flex flex-col divide-y divide-border border-t border-border">
						{props.notes.map((note) => (
							<NoteRow note={note} key={note.id} ratingScale={props.ratingScale} />
						))}
					</ul>
				)}
				<WorkoutNotes notes={props.workoutNotes} />
			</section>
		</Card>
	);
}

function DeleteNoteConfirmation(props: {
	readonly noteId: string;
	readonly onClose: () => void;
	readonly onDeleted: () => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const text = useFitnessMessages();
	const { onDeleted } = props;
	const remove = useBackgroundSubmission(deleteNote);
	return (
		<DestructiveConfirmation
			onClose={props.onClose}
			pending={remove.isSending}
			triggerRef={props.triggerRef}
			pendingLabel={text("common.status.deleting")}
			title={text("client.exercise.notes.delete-title")}
			detail={text("client.exercise.notes.delete-detail")}
			actionLabel={text("client.exercise.notes.delete-action")}
			errorMessage={failureMessage(text, remove.error, "delete")}
			onConfirm={() => remove.submit({ note: { noteId: props.noteId } }, { onAccepted: onDeleted })}
		/>
	);
}

function WorkoutNotes(props: { readonly notes: readonly WorkoutNote[] }) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const t = useT();
	if (props.notes.length === 0) {
		return null;
	}
	return (
		<div className="flex flex-col gap-3 border-t border-border pt-4">
			<h3 className={cardHeadingClass}>{text("client.exercise.notes.from-workouts")}</h3>
			<ul className="flex flex-col gap-3">
				{props.notes.map((note) => (
					<li key={note.text} className="flex flex-col gap-0.5">
						<span className="whitespace-pre-wrap break-words text-body text-text">
							{text("client.exercise.notes.quote", { note: note.text })}
						</span>
						<span className="text-label text-text-muted">
							{joinMeta(t, [
								note.source.kind === "set" ? text("client.sheet.note") : note.source.name,
								note.latestAt === null ? null : formatShortDate(formatters, note.latestAt, null),
								note.count > 1 ? text("client.exercise.notes.times", { count: note.count }) : null,
							])}
						</span>
					</li>
				))}
			</ul>
		</div>
	);
}

function NoteRow(props: { readonly note: Note; readonly ratingScale: RatingScale }) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { note } = props;
	const deleteTrigger = useRef<HTMLButtonElement>(null);
	const [editing, setEditing] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const hasText = note.text !== null && note.text.trim() !== "";
	if (editing) {
		return (
			<li className="py-3">
				<NoteEditor
					note={note}
					ratingScale={props.ratingScale}
					onCancel={() => setEditing(false)}
					onChanged={() => setEditing(false)}
				/>
			</li>
		);
	}
	return (
		<li className="flex flex-col gap-2 py-3">
			<div className="flex flex-wrap items-center justify-between gap-2 text-label text-text-muted">
				<span>{formatShortDate(formatters, note.occurredAt, null)}</span>
				{note.rating === null ? null : (
					<RatingValue
						rating={note.rating}
						scale={props.ratingScale}
						className="text-accent-text"
					/>
				)}
			</div>
			<p
				className={clsx(
					"whitespace-pre-wrap break-words text-body",
					hasText ? "text-text" : "text-text-muted italic",
				)}
			>
				{hasText ? note.text : text("client.exercise.notes.empty")}
			</p>
			<div className="flex gap-2">
				<Button
					variant="ghost"
					onClick={() => setEditing(true)}
					aria-label={text("client.exercise.notes.edit-label")}
				>
					{text("common.action.edit")}
				</Button>
				<Button
					variant="ghost"
					ref={deleteTrigger}
					onClick={() => setConfirming(true)}
					aria-label={text("client.exercise.notes.delete-action")}
				>
					{text("common.action.delete")}
				</Button>
			</div>
			{confirming ? (
				<DeleteNoteConfirmation
					noteId={note.id}
					triggerRef={deleteTrigger}
					onClose={() => setConfirming(false)}
					onDeleted={() => setConfirming(false)}
				/>
			) : null}
		</li>
	);
}

function NoteEditor(props: {
	readonly note: Note;
	readonly onCancel: () => void;
	readonly onChanged: () => void;
	readonly ratingScale: RatingScale;
}) {
	const inputId = useId();
	const messages = useFitnessMessages();
	const rating = useRatingDraft(props.note.rating, props.ratingScale);
	const update = useBackgroundSubmission(updateNote);
	const { onChanged } = props;
	const form = useAppForm({
		defaultValues: { text: props.note.text ?? "" },
		onSubmit: ({ value }) => {
			if (rating.result.valid) {
				update.submit(
					{
						note: { noteId: props.note.id, text: value.text.trim(), rating: rating.result.rating },
					},
					{ onAccepted: onChanged },
				);
			}
		},
	});
	const message = failureMessage(messages, update.error, "save");
	return (
		<form.AppForm>
			<div className="flex flex-col gap-3">
				<label htmlFor={inputId} className="sr-only">
					{messages("client.exercise.notes.edit-label")}
				</label>
				<form.Field name="text">
					{(field) => (
						<TextArea
							rows={3}
							id={inputId}
							value={field.value}
							onBlur={field.handleBlur}
							onChange={(event) => field.handleChange(event.currentTarget.value)}
						/>
					)}
				</form.Field>
				<RatingInput
					value={rating.draft}
					scale={props.ratingScale}
					onChange={rating.setDraft}
					disabled={update.isSending}
				/>
				<div className="flex gap-2">
					<form.Subscribe selector={(state) => state.values.text.trim() === ""}>
						{(empty) => (
							<form.SubmitButton disabled={empty || !rating.result.valid || update.isSending}>
								{update.isSending
									? messages("common.status.saving")
									: messages("common.action.save")}
							</form.SubmitButton>
						)}
					</form.Subscribe>
					<Button variant="secondary" onClick={props.onCancel} disabled={update.isSending}>
						{messages("common.action.cancel")}
					</Button>
				</div>
				{message === undefined ? null : <StatusMessage tone="error">{message}</StatusMessage>}
			</div>
		</form.AppForm>
	);
}

function NoteComposer(props: {
	readonly exerciseId: string;
	readonly onSaved: () => void;
	readonly focusRequest: number;
	readonly ratingScale: RatingScale;
}) {
	const { onSaved } = props;
	const inputId = useId();
	const messages = useFitnessMessages();
	const textArea = useRef<HTMLTextAreaElement>(null);
	const handledFocusRequest = useRef(props.focusRequest);
	const rating = useRatingDraft(null, props.ratingScale);
	const create = useBackgroundSubmission(createNote);
	const { focusRequest } = props;
	useEffect(() => {
		if (focusRequest !== handledFocusRequest.current) {
			handledFocusRequest.current = focusRequest;
			textArea.current?.focus();
		}
	}, [focusRequest]);
	const form = useAppForm({
		defaultValues: { text: "" },
		onSubmit: ({ value }) => {
			if (rating.result.valid) {
				create.submit(
					{
						note: {
							text: value.text.trim(),
							exerciseId: props.exerciseId,
							...(rating.result.rating === null ? {} : { rating: rating.result.rating }),
						},
					},
					{ onAccepted: onSaved },
				);
			}
		},
	});
	const message = failureMessage(messages, create.error, "save");
	return (
		<form.AppForm>
			<div className="flex flex-col gap-3">
				<label htmlFor={inputId} className="text-label font-semibold text-text-muted">
					{messages("client.exercise.notes.new-label")}
				</label>
				<form.Field name="text">
					{(field) => (
						<TextArea
							rows={3}
							id={inputId}
							ref={textArea}
							value={field.value}
							onBlur={field.handleBlur}
							placeholder={messages("client.exercise.notes.placeholder")}
							onChange={(event) => field.handleChange(event.currentTarget.value)}
						/>
					)}
				</form.Field>
				<div className="flex flex-wrap items-end justify-between gap-3">
					<RatingInput
						value={rating.draft}
						scale={props.ratingScale}
						onChange={rating.setDraft}
						disabled={create.isSending}
					/>
					<form.Subscribe selector={(state) => state.values.text.trim() === ""}>
						{(empty) => (
							<form.SubmitButton disabled={empty || !rating.result.valid || create.isSending}>
								{create.isSending
									? messages("common.status.saving")
									: messages("client.exercise.notes.save")}
							</form.SubmitButton>
						)}
					</form.Subscribe>
				</div>
				{message === undefined ? null : <StatusMessage tone="error">{message}</StatusMessage>}
			</div>
		</form.AppForm>
	);
}
