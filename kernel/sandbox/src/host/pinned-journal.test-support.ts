import {
	type WorkflowReplayJournalEntry,
	workflowReplayJournalEntrySchema,
} from "@ryot-app/plugin-backend-sdk/workflow/protocol";
import { Effect, Schema } from "effect";

import { encodeJson } from "./host-call-args.test-support";
import {
	memorySandboxJournal,
	SANDBOX_JOURNAL_CHUNK_BYTES,
	type SandboxPinnedJournal,
} from "./pinned-journal";

const decodeEntry = (text: string) =>
	Schema.decodeEffect(Schema.fromJsonString(workflowReplayJournalEntrySchema))(text).pipe(
		Effect.orDie,
	);

export const emptyPinnedJournal: SandboxPinnedJournal = {
	bytes: 2,
	entries: [],
	readChunk: () => Effect.succeed(null),
};

export const memoryPinnedJournal = Effect.fnUntraced(function* (
	entries: ReadonlyArray<WorkflowReplayJournalEntry>,
): Effect.fn.Return<SandboxPinnedJournal> {
	return memorySandboxJournal(
		yield* Effect.forEach(entries, ({ value, request }) => encodeJson({ value, request })),
	);
});

export const readPinnedJournal = Effect.fnUntraced(function* (journal: SandboxPinnedJournal) {
	const entries: WorkflowReplayJournalEntry[] = [];
	for (const [index, [bytes, chunks]] of journal.entries.entries()) {
		const text = new Uint8Array(bytes);
		for (let chunk = 0; chunk < chunks; chunk += 1) {
			const data = yield* journal.readChunk(index, chunk);
			if (data === null) {
				return null;
			}
			text.set(data, chunk * SANDBOX_JOURNAL_CHUNK_BYTES);
		}
		entries.push(yield* decodeEntry(new TextDecoder().decode(text)));
	}
	return entries;
});
