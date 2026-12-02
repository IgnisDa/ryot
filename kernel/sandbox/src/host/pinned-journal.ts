import { sha256Hex } from "@ryot-app/ts-utils/crypto";
import { Effect, Schema } from "effect";

import { MiB, SANDBOX_LIMITS } from "../protocol/limits";

export const SANDBOX_JOURNAL_CHUNK_BYTES = MiB;

const entryPin = Schema.Tuple([
	Schema.Int.check(
		Schema.isBetween({ minimum: 1, maximum: SANDBOX_LIMITS.bridge.durableResponseBytes }),
	),
	Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
	Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
]).check(
	Schema.makeFilter(
		([bytes, chunks]) =>
			chunks === Math.ceil(bytes / SANDBOX_JOURNAL_CHUNK_BYTES) ||
			"Expected one chunk per started MiB",
	),
);
export type SandboxJournalPin = typeof entryPin.Type;
export const SandboxJournalPins = Schema.Array(entryPin).check(
	Schema.isMaxLength(SANDBOX_LIMITS.hostCalls.total),
);

export const SandboxJournalInspection = Schema.Struct({
	entries: SandboxJournalPins,
	bytes: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: SANDBOX_LIMITS.journalBytes })),
});
export type SandboxJournalInspection = typeof SandboxJournalInspection.Type;

const encoder = new TextEncoder();

export const chunkSandboxJournalEntry = (text: string) => {
	const bytes = encoder.encode(text);
	const chunks: Uint8Array[] = [];
	for (let start = 0; start < bytes.byteLength; start += SANDBOX_JOURNAL_CHUNK_BYTES) {
		chunks.push(bytes.subarray(start, start + SANDBOX_JOURNAL_CHUNK_BYTES));
	}
	const pin: SandboxJournalPin = [bytes.byteLength, chunks.length, sha256Hex(text)];
	return { pin, chunks };
};

export type SandboxPinnedJournal = SandboxJournalInspection & {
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
