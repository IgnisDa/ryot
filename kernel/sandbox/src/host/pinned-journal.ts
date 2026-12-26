import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Effect } from "effect";

import { MiB } from "../protocol/limits";

export const SANDBOX_JOURNAL_CHUNK_BYTES = MiB;

type SandboxJournalPin = readonly [bytes: number, chunks: number, digest: string];

const encoder = new TextEncoder();

const chunkSandboxJournalEntry = (text: string) => {
	const bytes = encoder.encode(text);
	const chunks: Uint8Array[] = [];
	for (let start = 0; start < bytes.byteLength; start += SANDBOX_JOURNAL_CHUNK_BYTES) {
		chunks.push(bytes.subarray(start, start + SANDBOX_JOURNAL_CHUNK_BYTES));
	}
	const pin: SandboxJournalPin = [bytes.byteLength, chunks.length, sha256Hex(text)];
	return { pin, chunks };
};

export type SandboxPinnedJournal = {
	readonly bytes: number;
	readonly entries: ReadonlyArray<SandboxJournalPin>;
	// A fresh copy, which the reader zeroes once it is sent; null outside the pinned entries.
	readonly readChunk: (index: number, chunk: number) => Effect.Effect<null | Uint8Array>;
};

/** Pins journal entries the caller holds as JSON text. */
export const memorySandboxJournal = (texts: ReadonlyArray<string>): SandboxPinnedJournal => {
	const chunked = texts.map(chunkSandboxJournalEntry);
	return {
		entries: chunked.map(({ pin }) => pin),
		bytes: chunked.reduce((sum, { pin }, index) => sum + pin[0] + (index === 0 ? 0 : 1), 2),
		readChunk: (index, chunk) => Effect.sync(() => chunked[index]?.chunks[chunk]?.slice() ?? null),
	};
};
