import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Button, Card, StatusMessage, TextArea } from "@ryot-io/plugin-ui-sdk";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import clsx from "clsx";
import { Effect } from "effect";
import { useState } from "react";

import { readJournalDraft, writeJournalDraft } from "./journal-draft";
import { type NoteInput, noteKeyQuery, noteMutation } from "./journal-service";

export function Composer() {
	const key = useRyotQuery(noteKeyQuery, undefined, { refreshOnMutation: false });
	return key.data ? <NoteForm key={key.data} storageKey={key.data} /> : null;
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
	const [focused, setFocused] = useState(false);
	const writing = focused || text !== "" || retry !== undefined;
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
		<Card className="grid gap-3">
			<label className="grid gap-3 text-body font-semibold">
				{t(kernelMessage("client.home.journal.note"))}
				<TextArea
					value={text}
					maxLength={4096}
					rows={writing ? 3 : 1}
					className="w-full font-normal"
					onFocus={() => setFocused(true)}
					onBlur={() => setFocused(false)}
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
			<div
				className={clsx("flex items-center justify-between gap-2", !writing && !saved && "sr-only")}
			>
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
		</Card>
	);
}
