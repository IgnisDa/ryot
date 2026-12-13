import type {
	Question,
	QuestionEdit,
	QuestionLibrary,
	SavedQuestion,
} from "@ryot-io/contract/modules/applications/questions";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	DestructiveConfirmation,
	Dialog,
	Field,
	IconButton,
	Row,
	RowGroup,
	Skeleton,
	StatusMessage,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { trackerEditFailure } from "#/modules/trackers/service";

import { QuestionBuilder } from "./builder";
import { QuestionResults } from "./results";
import { editQuestionsMutation, libraryQuery } from "./service";

const NAME_LIMIT = 120;

const sameQuestion = (left: Question, right: Question) =>
	stableStringify(left) === stableStringify(right);

const editFailure = (
	error: Error,
	fallback: "client.questions.save-failed" | "client.questions.delete-failed",
) => {
	const failure = trackerEditFailure(error);
	if (failure.kind === "rejected") {
		return failure.reason;
	}
	return kernelMessage(failure.kind === "changed" ? "client.questions.changed" : fallback);
};

export function QuestionsScreen() {
	const t = useT();
	const library = useRyotQuery(libraryQuery);
	const [question, setQuestion] = useState<null | Question>(null);
	const [reruns, setReruns] = useState(0);
	const [loaded, setLoaded] = useState<{ readonly id: number; readonly question?: Question }>({
		id: 0,
	});
	if (library.data === undefined) {
		return library.isError ? (
			<StatusMessage
				tone="error"
				action={{ onClick: library.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.questions.load-failed"))}
			</StatusMessage>
		) : (
			<LibrarySkeleton />
		);
	}
	const data = library.data;
	const saved =
		question !== null && data.saved.some((item) => sameQuestion(item.question, question));
	const run = (next: Question) => {
		if (question !== null && sameQuestion(question, next)) {
			setReruns(reruns + 1);
		} else {
			setQuestion(next);
		}
	};
	const runSaved = (next: Question) => {
		setLoaded({ question: next, id: loaded.id + 1 });
		run(next);
	};
	const drafted = (next: Question | undefined) => {
		if (question !== null && (next === undefined || !sameQuestion(question, next))) {
			setQuestion(null);
		}
	};
	return (
		<div className="grid gap-6">
			{data.saved.length === 0 ? null : (
				<SavedQuestions library={data} onRun={runSaved} active={question} />
			)}
			<QuestionBuilder
				onRun={run}
				key={loaded.id}
				sources={data.sources}
				onDraftChange={drafted}
				initial={loaded.question}
			/>
			{question === null ? null : (
				<QuestionResults
					reruns={reruns}
					question={question}
					actions={saved ? null : <SaveQuestion question={question} revision={data.revision} />}
				/>
			)}
		</div>
	);
}

function useEdit() {
	const edit = useRyotMutation(editQuestionsMutation);
	const submit = (input: QuestionEdit, onDone: () => void) =>
		void Effect.runPromise(
			edit
				.mutateEffect(input)
				.pipe(Effect.match({ onSuccess: onDone, onFailure: () => undefined })),
		);
	return { edit, submit };
}

function LibrarySkeleton() {
	const t = useT();
	return (
		<div
			role="status"
			className="grid gap-3"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-4 w-28 rounded-md" />
			<Skeleton className="h-12 rounded-lg" />
			<Skeleton className="h-32 rounded-lg" />
		</div>
	);
}

function SavedQuestions(props: {
	readonly active: null | Question;
	readonly library: QuestionLibrary;
	readonly onRun: (question: Question) => void;
}) {
	const t = useT();
	return (
		<section className="grid gap-2">
			<h2 className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.questions.saved"))}
			</h2>
			<RowGroup>
				{props.library.saved.map((saved) => {
					const active = props.active !== null && sameQuestion(saved.question, props.active);
					return (
						<Row
							key={saved.id}
							title={saved.name}
							trailing={
								<span className="flex items-center gap-1">
									<Button
										size="sm"
										aria-pressed={active}
										variant={active ? "secondary" : "ghost"}
										onClick={() => props.onRun(saved.question)}
										aria-label={t(
											kernelMessage("client.questions.run-label", { name: saved.name }),
										)}
									>
										<AppIcon name="play" />
										{t(kernelMessage("client.questions.run"))}
									</Button>
									<DeleteQuestion saved={saved} revision={props.library.revision} />
								</span>
							}
						/>
					);
				})}
			</RowGroup>
		</section>
	);
}

function DeleteQuestion(props: { readonly revision: number; readonly saved: SavedQuestion }) {
	const t = useT();
	const { edit, submit } = useEdit();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [confirming, setConfirming] = useState(false);
	const close = () => {
		edit.reset();
		setConfirming(false);
	};
	return (
		<>
			<IconButton
				size="sm"
				ref={triggerRef}
				onClick={() => setConfirming(true)}
				label={t(kernelMessage("client.questions.delete-label", { name: props.saved.name }))}
			>
				<AppIcon name="trash-2" />
			</IconButton>
			{confirming ? (
				<DestructiveConfirmation
					onClose={close}
					triggerRef={triggerRef}
					pending={edit.isPending}
					actionLabel={t(kernelMessage("common.action.delete"))}
					title={t(kernelMessage("client.questions.delete-title"))}
					detail={t(kernelMessage("client.questions.delete-detail"))}
					errorMessage={
						edit.error === null
							? undefined
							: t(editFailure(edit.error, "client.questions.delete-failed"))
					}
					onConfirm={() =>
						submit(
							{ revision: props.revision, change: { kind: "delete", id: props.saved.id } },
							close,
						)
					}
				/>
			) : null}
		</>
	);
}

function SaveQuestion(props: { readonly revision: number; readonly question: Question }) {
	const t = useT();
	const edge = useEdge();
	const { edit, submit } = useEdit();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const triggerRef = useRef<HTMLButtonElement>(null);
	const close = () => {
		setOpen(false);
		setName("");
		edit.reset();
	};
	const trimmed = name.trim();
	const save = () =>
		submit(
			{
				revision: props.revision,
				change: {
					kind: "save",
					saved: { name: trimmed, id: createUuid(), question: props.question },
				},
			},
			close,
		);
	return (
		<>
			<Button size="sm" ref={triggerRef} variant="secondary" onClick={() => setOpen(true)}>
				<AppIcon name="bookmark" />
				{t(kernelMessage("client.questions.save"))}
			</Button>
			{open ? (
				<Dialog
					onClose={close}
					triggerRef={triggerRef}
					placement={edge.compact ? "sheet" : "center"}
					closeLabel={t(kernelMessage("common.action.close"))}
					title={t(kernelMessage("client.questions.save-title"))}
					footer={
						<>
							<Button onClick={close} variant="secondary" disabled={edit.isPending}>
								{t(kernelMessage("common.action.cancel"))}
							</Button>
							<Button onClick={save} loading={edit.isPending} disabled={trimmed === ""}>
								{t(kernelMessage("common.action.save"))}
							</Button>
						</>
					}
				>
					<form
						className="grid gap-3"
						onSubmit={(event) => {
							event.preventDefault();
							if (trimmed !== "" && !edit.isPending) {
								save();
							}
						}}
					>
						<Field label={t(kernelMessage("client.questions.name"))}>
							{(control) => (
								<TextField
									{...control}
									autoFocus
									value={name}
									maxLength={NAME_LIMIT}
									onChange={(event) => setName(event.target.value)}
								/>
							)}
						</Field>
						{edit.error === null ? null : (
							<StatusMessage tone="error">
								{t(editFailure(edit.error, "client.questions.save-failed"))}
							</StatusMessage>
						)}
					</form>
				</Dialog>
			) : null}
		</>
	);
}
