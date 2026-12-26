import { csvRecordEnds } from "@ryot-io/plugin-backend-sdk/csv";
import {
	readGzipRange,
	readZipEntryRange,
	type ZipEntry,
} from "@ryot-io/plugin-backend-sdk/fflate";
import { readArtifactRange } from "@ryot-io/plugin-backend-sdk/filesystem";
import { IMPORT_RECORD_MAX_BYTES, ImportPipelineError } from "@ryot-io/plugin-backend-sdk/imports";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { concatBytes, utf8ByteLength } from "@ryot-io/ts-utils/bytes";

export type ImportFrame = { readonly end: number; readonly start: number };

export type ImportByteRange = {
	readonly bytes: Uint8Array;
	readonly next: null | number;
	readonly size?: number | undefined;
};

/** Complete records in a window, the bytes they account for, and whether the document closed. */
export type ImportFraming = {
	readonly closed: boolean;
	readonly consumed: number;
	readonly frames: ReadonlyArray<ImportFrame>;
};

/** Reads an upload, a ZIP entry, or a gzip stream in windows of `length` decoded bytes. */
export const importSourceBytes =
	(input: {
		readonly key: string;
		readonly length: number;
		readonly gzip?: boolean | undefined;
		readonly entry?: ZipEntry | undefined;
	}) =>
	(offset: number) => {
		const { key, entry, length } = input;
		if (entry !== undefined) {
			return readZipEntryRange({ key, entry, offset, length });
		}
		if (input.gzip === true) {
			return readGzipRange({ key, offset, length });
		}
		return readArtifactRange(offset, length, key).pipe(
			Effect.map(({ size, bytes }) => ({
				size,
				bytes,
				next: offset + bytes.length < size ? offset + bytes.length : null,
			})),
		);
	};

const sourceRecordTooLarge = () =>
	new ImportPipelineError({ message: "Import source record exceeds its byte limit" });

/**
 * The carried bytes of a source and the windows read after them. `more` appends the next window and
 * `drop` discards consumed leading bytes; holding more than IMPORT_RECORD_MAX_BYTES before the next
 * window means a record exceeds it.
 */
export const importByteReader = <Failure, Requirements>(input: {
	readonly offset: number;
	readonly carry: Uint8Array;
	readonly eof?: boolean | undefined;
	readonly read: (offset: number) => Effect.Effect<ImportByteRange, Failure, Requirements>;
}) => {
	let bytes = input.carry;
	let offset = input.offset;
	let eof = input.eof ?? false;
	let size: number | undefined;
	return {
		get eof() {
			return eof;
		},
		get size() {
			return size;
		},
		get bytes() {
			return bytes;
		},
		get offset() {
			return offset;
		},
		drop: (count: number) => {
			bytes = bytes.subarray(count);
		},
		more: Effect.fnUntraced(function* () {
			if (bytes.length > IMPORT_RECORD_MAX_BYTES) {
				return yield* sourceRecordTooLarge();
			}
			const range = yield* input.read(offset);
			offset += range.bytes.length;
			eof = range.next === null;
			size = range.size ?? size;
			bytes = concatBytes(bytes, range.bytes);
			return range;
		}),
	};
};

export const csvFraming = (bytes: Uint8Array, eof: boolean): ImportFraming => {
	const ends = csvRecordEnds(bytes, eof);
	return {
		closed: eof,
		consumed: ends.at(-1) ?? 0,
		frames: ends.map((end, index) => ({ end, start: ends[index - 1] ?? 0 })),
	};
};

const whitespace = (byte: number | undefined) =>
	byte === 32 || byte === 10 || byte === 13 || byte === 9;

/**
 * Frames the values of a JSON array. `opened` continues after the opening bracket, and
 * `expectSeparator` after a value; `allowTrailing` accepts data after the closing bracket.
 */
export const jsonArrayFrames = (
	bytes: Uint8Array,
	eof: boolean,
	opened: boolean,
	allowTrailing = false,
	expectSeparator = opened,
	maxFrames = Number.POSITIVE_INFINITY,
) => {
	let cursor = 0;
	let isOpened = opened;
	let separatorRequired = expectSeparator;
	const frames: Array<ImportFrame> = [];
	while (whitespace(bytes[cursor])) {
		cursor++;
	}
	if (!isOpened) {
		if (bytes[cursor] !== 91) {
			throw new Error("Source JSON must be an array");
		}
		cursor++;
		isOpened = true;
	}
	let consumed = cursor;
	while (cursor < bytes.length) {
		while (whitespace(bytes[cursor])) {
			cursor++;
		}
		if (cursor === bytes.length) {
			break;
		}
		if (separatorRequired && bytes[cursor] !== 93) {
			if (bytes[cursor] !== 44) {
				throw new Error("JSON array records must be separated by a comma");
			}
			cursor++;
			while (whitespace(bytes[cursor])) {
				cursor++;
			}
			if (bytes[cursor] === 93) {
				throw new Error("JSON arrays cannot end with a comma");
			}
			if (cursor === bytes.length) {
				break;
			}
		}
		if (bytes[cursor] === 93) {
			cursor++;
			while (whitespace(bytes[cursor])) {
				cursor++;
			}
			if (cursor < bytes.length && !allowTrailing) {
				throw new Error("Unexpected data after source JSON array");
			}
			return { frames, closed: true, opened: isOpened, consumed: cursor };
		}
		const start = cursor;
		let depth = 0;
		let quoted = false;
		let escaped = false;
		let complete = false;
		for (; cursor < bytes.length; cursor++) {
			const byte = bytes[cursor];
			if (quoted) {
				if (escaped) {
					escaped = false;
				} else if (byte === 92) {
					escaped = true;
				} else if (byte === 34) {
					quoted = false;
					if (depth === 0) {
						cursor++;
						complete = true;
						break;
					}
				}
				continue;
			}
			if (byte === 34) {
				quoted = true;
			} else if (byte === 123 || byte === 91) {
				depth++;
			} else if (byte === 125 || byte === 93) {
				if (depth === 0) {
					complete = cursor > start;
					break;
				}
				depth--;
				if (depth === 0) {
					cursor++;
					complete = true;
					break;
				}
			} else if (depth === 0 && (byte === 44 || whitespace(byte))) {
				complete = cursor > start;
				break;
			}
		}
		if (!complete) {
			if (eof && cursor > start) {
				throw new Error("Source JSON ends inside a record");
			}
			break;
		}
		frames.push({ start, end: cursor });
		consumed = cursor;
		separatorRequired = true;
		if (frames.length >= maxFrames) {
			return { frames, consumed, closed: false, opened: isOpened };
		}
	}
	if (eof) {
		throw new Error("Source JSON array is not closed");
	}
	return { frames, consumed, closed: false, opened: isOpened };
};

/** Frames each `tag` element of an XML document whose root element is `root`. */
export const xmlElementFraming =
	(tag: string, root: string) =>
	(bytes: Uint8Array, eof: boolean): ImportFraming => {
		const text = new TextDecoder("latin1").decode(bytes);
		const frames: Array<ImportFrame> = [];
		const stack: string[] = [];
		let start: null | number = null;
		let closed = false;
		let consumed = 0;
		for (let cursor = 0; cursor < text.length;) {
			const open = text.indexOf("<", cursor);
			if (open < 0) {
				break;
			}
			const opaque = [
				{ suffix: "]]>", prefix: "<![CDATA[" },
				{ suffix: "-->", prefix: "<!--" },
				{ prefix: "<?", suffix: "?>" },
			].find((block) => text.startsWith(block.prefix, open));
			if (opaque) {
				const end = text.indexOf(opaque.suffix, open + opaque.prefix.length);
				if (end < 0) {
					if (eof) {
						throw new Error("XML ends inside an opaque block");
					}
					break;
				}
				cursor = end + opaque.suffix.length;
				continue;
			}
			let end = open + 1;
			let quote = "";
			for (; end < text.length; end++) {
				const character = text[end];
				if (quote) {
					if (character === quote) {
						quote = "";
					}
				} else if (character === '"' || character === "'") {
					quote = character;
				} else if (character === ">") {
					break;
				}
			}
			if (end === text.length) {
				if (eof) {
					throw new Error("XML ends inside a tag");
				}
				break;
			}
			const token = text
				.slice(open, end + 1)
				.match(/^<\s*(\/?)\s*([\w:.-]+)(?:\s[^<>]*?)?(\/?)\s*>$/);
			if (!token?.[2]) {
				throw new Error("Invalid XML tag");
			}
			const name = token[2];
			const closing = !!token[1];
			const selfClosing = !!token[3];
			if (start === null && !closing && name === tag) {
				if (closed) {
					throw new Error("XML item follows its root close");
				}
				start = open;
			}
			if (start !== null) {
				if (closing) {
					if (stack.pop() !== name) {
						throw new Error(`Unexpected closing XML tag ${name}`);
					}
				} else if (!selfClosing) {
					stack.push(name);
				}
				if (!stack.length) {
					frames.push({ start, end: end + 1 });
					consumed = end + 1;
					start = null;
				}
			} else if (closing && name === root) {
				closed = true;
				consumed = end + 1;
			}
			cursor = end + 1;
		}
		if (eof && start !== null) {
			throw new Error("XML ends inside an item");
		}
		return { frames, closed, consumed };
	};

const textDecoder = new TextDecoder("utf-8", { fatal: true });

export const decodeImportText = (bytes: Uint8Array) =>
	Effect.try({
		try: () => textDecoder.decode(bytes),
		catch: () => new ImportPipelineError({ message: "Import source is not UTF-8 text" }),
	});

export const frameImportBytes = (
	frame: (bytes: Uint8Array, eof: boolean) => ImportFraming,
	bytes: Uint8Array,
	eof: boolean,
) =>
	Effect.try({
		try: () => frame(bytes, eof),
		catch: (cause) =>
			new ImportPipelineError({
				message: cause instanceof Error ? cause.message : "Import source framing failed",
			}),
	});

/**
 * Collects one page of records from a source: it reads windows after `carry` until the framer
 * finds records or the document ends, then folds frames through `take` in order. A frame's records
 * count only while they fit `pageBytes` once serialized; `take` may `resume`, keeping its records
 * and returning to the same frame on the next page. The state of the last accepted frame is
 * returned, with the unconsumed bytes to carry.
 */
export const collectImportPage = Effect.fnUntraced(function* <
	Record,
	State,
	ReadFailure,
	ReadRequirements,
	TakeFailure,
	TakeRequirements,
	SerializeFailure,
>(input: {
	readonly state: State;
	readonly offset: number;
	readonly carry: Uint8Array;
	readonly pageBytes: number;
	readonly eof?: boolean | undefined;
	readonly frame: (bytes: Uint8Array, eof: boolean) => ImportFraming;
	readonly serialize: (records: ReadonlyArray<Record>) => Effect.Effect<string, SerializeFailure>;
	readonly read: (offset: number) => Effect.Effect<ImportByteRange, ReadFailure, ReadRequirements>;
	readonly take: (
		frame: Uint8Array,
		state: State,
	) => Effect.Effect<
		{ readonly state: State; readonly resume?: boolean; readonly records: ReadonlyArray<Record> },
		TakeFailure,
		TakeRequirements
	>;
}) {
	const reader = importByteReader(input);
	let framing = yield* frameImportBytes(input.frame, reader.bytes, reader.eof);
	while (!framing.frames.length && !framing.closed && !reader.eof) {
		yield* reader.more();
		framing = yield* frameImportBytes(input.frame, reader.bytes, reader.eof);
	}
	const { bytes } = reader;
	const records: Record[] = [];
	let state = input.state;
	let length = 0;
	let accepted = 0;
	let consumed = framing.frames[0]?.start ?? framing.consumed;
	for (const frame of framing.frames) {
		if (frame.end - frame.start > IMPORT_RECORD_MAX_BYTES) {
			return yield* sourceRecordTooLarge();
		}
		const taken = yield* input.take(bytes.subarray(frame.start, frame.end), state);
		const size = utf8ByteLength(yield* input.serialize(taken.records));
		if (size > IMPORT_RECORD_MAX_BYTES) {
			return yield* new ImportPipelineError({
				message: "Normalized import record exceeds its byte limit",
			});
		}
		if (records.length && length + size > input.pageBytes) {
			break;
		}
		records.push(...taken.records);
		length += size;
		state = taken.state;
		if (taken.resume === true) {
			consumed = frame.start;
			break;
		}
		accepted++;
		consumed = frame.end;
		if (length >= input.pageBytes) {
			break;
		}
	}
	const allConsumed = accepted === framing.frames.length;
	return {
		state,
		records,
		allConsumed,
		eof: reader.eof,
		size: reader.size,
		offset: reader.offset,
		closed: framing.closed,
		tail: bytes.slice(allConsumed ? framing.consumed : consumed),
	};
});
