import { describe, expect } from "bun:test";

import {
	collectImportPage,
	csvFraming,
	importByteReader,
	xmlElementFraming,
} from "@ryot-app/plugin-backend-sdk/import-source";
import { IMPORT_RECORD_MAX_BYTES } from "@ryot-app/plugin-backend-sdk/imports";
import { Effect } from "@ryot-app/plugin-kit/effect";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const windows = (text: string, size: number) => {
	const bytes = encoder.encode(text);
	const reads: number[] = [];
	const read = (offset: number) => {
		reads.push(offset);
		const window = bytes.subarray(offset, offset + size);
		const next = offset + window.length;
		return Effect.succeed({
			bytes: window,
			size: bytes.length,
			next: next < bytes.length ? next : null,
		});
	};
	return { read, reads };
};

const lines = (input: {
	readonly text: string;
	readonly window: number;
	readonly carry?: string;
	readonly pageBytes: number;
	readonly resumeAt?: string;
}) => {
	const source = windows(input.text, input.window);
	return collectImportPage({
		offset: 0,
		read: source.read,
		frame: csvFraming,
		state: { taken: 0 },
		pageBytes: input.pageBytes,
		carry: encoder.encode(input.carry ?? ""),
		serialize: (records: ReadonlyArray<string>) => Effect.succeed(records.join("")),
		take: (frame, state) => {
			const record = decoder.decode(frame).trim();
			return Effect.succeed({
				records: [record],
				state: { taken: state.taken + 1 },
				resume: record === input.resumeAt,
			});
		},
	}).pipe(Effect.map((page) => ({ ...page, reads: source.reads })));
};

describe("import source pages", () => {
	it.effect(
		"reads windows until a record is framed and carries the unconsumed bytes",
		() =>
			Effect.gen(function* () {
				const page = yield* lines({ window: 4, pageBytes: 100, text: "alpha\nbeta\ngam" });
				expect(page.reads).toEqual([0, 4]);
				expect(page.records).toEqual(["alpha"]);
				expect(page.state).toEqual({ taken: 1 });
				expect(decoder.decode(page.tail)).toBe("be");
				expect(page.eof).toBe(false);
			}),
		testTimeout,
	);

	it.effect(
		"stops at the page budget and keeps the state of accepted records only",
		() =>
			Effect.gen(function* () {
				const page = yield* lines({ window: 64, pageBytes: 6, text: "aaa\nbbb\nccc\n" });
				expect(page.records).toEqual(["aaa", "bbb"]);
				expect(page.state).toEqual({ taken: 2 });
				expect(decoder.decode(page.tail)).toBe("ccc\n");
				expect(page.allConsumed).toBe(false);
			}),
		testTimeout,
	);

	it.effect(
		"keeps a resumed record and returns to its frame",
		() =>
			Effect.gen(function* () {
				const page = yield* lines({
					window: 64,
					pageBytes: 100,
					resumeAt: "bbb",
					text: "aaa\nbbb\nccc\n",
				});
				expect(page.records).toEqual(["aaa", "bbb"]);
				expect(page.state).toEqual({ taken: 2 });
				expect(decoder.decode(page.tail)).toBe("bbb\nccc\n");
			}),
		testTimeout,
	);

	it.effect(
		"frames the final record without a newline at the end of the source",
		() =>
			Effect.gen(function* () {
				const page = yield* lines({ text: "b", window: 64, carry: "a\n", pageBytes: 100 });
				expect(page.records).toEqual(["a"]);
				const last = yield* lines({ text: "", window: 64, carry: "b", pageBytes: 100 });
				expect(last.records).toEqual(["b"]);
				expect(last.eof).toBe(true);
				expect(last.tail).toHaveLength(0);
			}),
		testTimeout,
	);

	it.effect(
		"fails a record that outgrows the record limit, framed or not",
		() =>
			Effect.gen(function* () {
				const unframed = yield* Effect.flip(
					lines({
						pageBytes: 100,
						window: 1024 * 1024,
						text: "x".repeat(IMPORT_RECORD_MAX_BYTES + 2),
					}),
				);
				expect(unframed.message).toBe("Import source record exceeds its byte limit");
				const framed = yield* Effect.flip(
					lines({
						pageBytes: 100,
						window: 4 * 1024 * 1024,
						text: `${"x".repeat(IMPORT_RECORD_MAX_BYTES + 1)}\n`,
					}),
				);
				expect(framed.message).toBe("Import source record exceeds its byte limit");
			}),
		testTimeout,
	);
});

describe("import byte reader", () => {
	it.effect(
		"drops consumed bytes and reports the end of the source",
		() =>
			Effect.gen(function* () {
				const reader = importByteReader({
					offset: 0,
					carry: new Uint8Array(),
					read: windows("abcdef", 4).read,
				});
				yield* reader.more();
				reader.drop(2);
				expect(decoder.decode(reader.bytes)).toBe("cd");
				yield* reader.more();
				expect(decoder.decode(reader.bytes)).toBe("cdef");
				expect(reader.offset).toBe(6);
				expect(reader.eof).toBe(true);
			}),
		testTimeout,
	);
});

describe("XML element framing", () => {
	it.effect(
		"frames each element and notes the root close",
		() =>
			Effect.sync(() => {
				const xml = "<list><item><a>1</a></item><!-- <item> --><item/></list>";
				const framing = xmlElementFraming("item", "list")(encoder.encode(xml), true);
				expect(framing.frames.map(({ end, start }) => xml.slice(start, end))).toEqual([
					"<item><a>1</a></item>",
					"<item/>",
				]);
				expect(framing.closed).toBe(true);
				expect(framing.consumed).toBe(xml.length);
			}),
		testTimeout,
	);
});
