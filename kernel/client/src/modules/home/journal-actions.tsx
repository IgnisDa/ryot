import type { JournalItem } from "@ryot-io/contract/modules/applications/history";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	MenuButton,
	StatusMessage,
	TextArea,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useState } from "react";

import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { useCaptureQuestions } from "#/modules/trackers/capture-questions";

import { readJournalDraft, writeJournalDraft } from "./journal-draft";
import {
	invokeMutation,
	type JournalInvocation,
	type NoteInput,
	noteKeyQuery,
	noteMutation,
	questionsMutation,
} from "./journal-service";

type Intent = "advance" | "progress" | "complete" | "bookmark";

export function Composer() {
	const key = useRyotQuery(noteKeyQuery, undefined, { refreshOnMutation: false });
	return key.data ? <NoteForm key={key.data} storageKey={key.data} /> : null;
}
export function JournalActions({
	item,
	onHide,
	onSaved,
	primary = false,
	discover = false,
}: {
	readonly item: JournalItem;
	readonly primary?: boolean;
	readonly discover?: boolean;
	readonly onHide?: undefined | ((id: string) => void);
	readonly onSaved?: undefined | ((title: string) => void);
}) {
	const t = useT();
	const schedule = useRyotSchedule();
	const { compact } = useEdge();
	const load = useRyotMutation(questionsMutation);
	const invoke = useRyotMutation(invokeMutation);
	const questions = useCaptureQuestions({
		compact,
		active: true,
		safeAreaBottom: 0,
		load: (request) => load.mutateEffect(request),
	});
	const [intent, setIntent] = useState<Intent>();
	const [value, setValue] = useState("");
	const [retry, setRetry] = useState<JournalInvocation>();
	const [error, setError] = useState<string>();
	const [busy, setBusy] = useState(false);

	const { action } = item;
	if (!action) {
		return null;
	}
	const { commands } = action;
	const { advance, progress } = commands;
	const amount = progress?.amount && item.maximum ? progress.amount : undefined;
	const maximum = amount ? (item.maximum ?? 100) : 100;
	const label = {
		advance: t(kernelMessage("client.home.journal.next")),
		progress: t(kernelMessage("client.home.journal.update")),
		complete: t(kernelMessage("client.home.journal.complete")),
		bookmark: t(kernelMessage("client.home.journal.bookmark")),
	};
	const close = () => {
		if (!busy) {
			setIntent(undefined);
			setError(undefined);
			setRetry(undefined);
			setValue("");
		}
	};
	const valid =
		intent !== "progress" ||
		(Number(value) > 0 && Number(value) <= maximum && (!amount || Number.isInteger(Number(value))));
	const save = (operation: Intent | undefined) => {
		if (!operation || busy || !valid) {
			return;
		}
		const submittedAt = new Date(schedule.now()).toISOString();
		setBusy(true);
		setError(undefined);
		void Effect.runPromise(
			Effect.gen(function* () {
				let submission = retry;
				if (!submission) {
					const idempotencyKey = createUuid();

					const entityId = item.entityId;
					const entry = () => {
						if (operation === "advance" && advance && item.nextId) {
							return {
								...advance.fields,
								[advance.parent]: entityId,
								[advance.children]: [item.nextId],
							};
						}
						if (operation === "progress" && progress) {
							return { ...progress.fields, entityId, [amount ?? progress.percent]: Number(value) };
						}
						return {
							...(operation === "bookmark" ? commands.bookmark : commands.complete),
							entityId,
						};
					};
					const request = {
						submittedAt,
						idempotencyKey,
						packageId: action.packageId,
						operationSlug: commands.operationSlug,
						input: { submittedAt, entry: entry(), submissionId: idempotencyKey },
					};
					const result = yield* questions.ask({
						input: request.input,
						packageId: request.packageId,
						operationSlug: request.operationSlug,
					});
					if (result.kind === "cancelled") {
						return;
					}
					submission = {
						request,
						contentHash: action.contentHash,
						...(result.captured ? { capture: result.captured.capture } : {}),
					};
				}
				const outcome = yield* invoke.mutateEffect(submission);
				if (outcome.outcome === "success") {
					onSaved?.(item.name);
					setIntent(undefined);
					setRetry(undefined);
					setValue("");
					return;
				}
				if (outcome.outcome === "failure" && outcome.reason === "transport") {
					setRetry(submission);
				} else {
					setRetry(undefined);
				}
				setIntent(operation);
				setError(
					outcome.outcome === "failure" && outcome.reason === "operation-rejected"
						? t(outcome.message)
						: t(kernelMessage("client.home.journal.failed")),
				);
			}).pipe(Effect.ensuring(Effect.sync(() => setBusy(false)))),
		);
	};
	const button = (kind: Intent) => (
		<Button
			size="sm"
			disabled={busy}
			aria-label={label[kind]}
			variant={discover || (kind === "complete" && progress) ? "secondary" : "primary"}
			onClick={() => {
				if (kind === "bookmark") {
					save(kind);
				} else {
					setIntent(kind);
				}
			}}
		>
			{discover && kind === "bookmark" ? (
				<>
					<AppIcon size="sm" name="plus" />
					{t(kernelMessage("common.action.save"))}
				</>
			) : (
				label[kind]
			)}
		</Button>
	);
	return (
		<div
			className={
				discover ? "flex items-center justify-between gap-1" : "flex flex-wrap items-center gap-2"
			}
		>
			{discover && commands.bookmark ? button("bookmark") : null}
			{!discover && progress ? button("progress") : null}
			{!discover && advance && item.nextId ? button("advance") : null}
			{!discover && commands.complete && (primary || !progress) ? button("complete") : null}
			{discover && onHide ? (
				<MenuButton
					disabled={busy}
					label={t(kernelMessage("client.home.shortcut.options", { name: item.name }))}
					items={[
						...(commands.complete
							? [{ key: "complete", label: label.complete, onSelect: () => setIntent("complete") }]
							: []),
						{
							key: "hide",
							onSelect: () => onHide(item.entityId),
							label: t(kernelMessage("client.home.journal.hide")),
						},
					]}
				/>
			) : null}
			{intent && !questions.dialog ? (
				<Dialog
					size="sm"
					onClose={close}
					placement={compact ? "sheet" : "center"}
					closeLabel={t(kernelMessage("common.action.close"))}
					title={intent === "progress" ? formatDisplayText(t, item.name) : label[intent]}
					footer={
						<Button disabled={!valid || busy} onClick={() => save(intent)}>
							{retry ? t(kernelMessage("common.action.try-again")) : label[intent]}
						</Button>
					}
				>
					{intent === "progress" ? (
						<label className="grid gap-2">
							{t(kernelMessage("client.home.journal.progress"))}
							<span className="flex items-center gap-2">
								<TextField
									min={0}
									type="number"
									max={maximum}
									value={value}
									inputMode="decimal"
									disabled={!!retry || busy}
									onChange={(event) => setValue(event.currentTarget.value)}
								/>
								{amount ? `/ ${maximum}` : "%"}
							</span>
						</label>
					) : (
						<p>{intent === "advance" ? (item.nextName ?? item.name) : item.name}</p>
					)}
					{error ? <StatusMessage tone="error">{error}</StatusMessage> : null}
				</Dialog>
			) : null}
			{questions.dialog}
		</div>
	);
}
function NoteForm({ storageKey }: { readonly storageKey: string }) {
	const [initial] = useState(() => readJournalDraft(storageKey));
	const t = useT();
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(noteMutation);
	const [text, setText] = useState(typeof initial === "string" ? initial : initial.note);
	const [retry, setRetry] = useState<NoteInput | undefined>(
		typeof initial === "string" ? undefined : initial,
	);
	const [saved, setSaved] = useState(false);
	const save = () => {
		if (!text.trim() || mutation.isPending) {
			return;
		}
		const note = retry ?? {
			note: text.trim(),
			idempotencyKey: createUuid(),
			submittedAt: new Date(schedule.now()).toISOString(),
			dayName: t(kernelMessage("client.home.journal.day")),
			noteName: t(kernelMessage("client.home.journal.entry")),
			journalName: t(kernelMessage("client.home.journal.journal")),
		};
		writeJournalDraft(storageKey, note);
		void Effect.runPromise(
			mutation.mutateEffect(note).pipe(
				Effect.match({
					onFailure: () => setRetry(note),
					onSuccess: () => {
						writeJournalDraft(storageKey, "");
						setText("");
						setRetry(undefined);
						setSaved(true);
					},
				}),
			),
		);
	};
	return (
		<div className="grid gap-3 rounded-xl border border-border-card bg-surface p-4">
			<label className="grid gap-3 text-body font-semibold">
				<span className="flex items-center gap-2">
					<AppIcon size="sm" name="pencil" />
					{t(kernelMessage("client.home.journal.note"))}
				</span>
				<TextArea
					rows={3}
					value={text}
					maxLength={4096}
					className="w-full font-normal"
					disabled={mutation.isPending || !!retry}
					placeholder={t(kernelMessage("client.home.journal.prompt"))}
					onChange={(event) => {
						setSaved(false);
						writeJournalDraft(storageKey, event.currentTarget.value);
						setText(event.currentTarget.value);
					}}
				/>
			</label>
			{retry ? (
				<StatusMessage tone="error">{t(kernelMessage("client.home.journal.failed"))}</StatusMessage>
			) : null}
			<div className="flex items-center justify-between gap-2">
				<span role="status" className="text-label">
					{saved ? t(kernelMessage("client.home.journal.saved")) : null}
				</span>
				{retry ? (
					<Button
						size="sm"
						variant="ghost"
						disabled={mutation.isPending}
						onClick={() => {
							writeJournalDraft(storageKey, "");
							setText("");
							setRetry(undefined);
						}}
					>
						{t(kernelMessage("client.personal.discard"))}
					</Button>
				) : null}
				<Button size="sm" onClick={save} disabled={!text.trim() || mutation.isPending}>
					{retry
						? t(kernelMessage("common.action.try-again"))
						: t(kernelMessage("client.home.journal.save"))}
				</Button>
			</div>
		</div>
	);
}
