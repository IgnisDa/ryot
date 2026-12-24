import {
	decodeImportText,
	frameImportBytes,
	importByteReader,
	importSourceBytes,
	jsonArrayFrames,
} from "@ryot-io/plugin-backend-sdk/import-source";
import { ImportPipelineError, importRecordReader } from "@ryot-io/plugin-backend-sdk/imports";
import { reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { adaptAnilistExport } from "./anilist";
import {
	decodeUnknownJson,
	normalizeMediaRecords,
	readMediaCarry,
	rejectUnreadableFile,
	serializeMediaRecords,
	sourceOutput,
	WINDOW_BYTES,
	writeMediaSourcePage,
	writeSortedRecords,
} from "./collection";
import {
	MediaRawSourceRecord,
	type MediaSourceInput,
	type MediaSourceRecord,
} from "./collection-schemas";

const encoder = new TextEncoder();
const NormalizationState = Schema.Struct({ user: Schema.optional(Schema.Unknown) });
const anilistFailure = (message: string) => new ImportPipelineError({ message });

export const collectAnilist = Effect.fn(function* (input: MediaSourceInput) {
	const reader = importByteReader({
		offset: input.offset,
		carry: yield* readMediaCarry(input),
		read: importSourceBytes({ key: "uploadToken", length: WINDOW_BYTES }),
	});
	let itemIndex = input.itemIndex;
	let section = input.header;
	let done = false;
	let arraySeparator = section.endsWith("|separator");
	section = section.split("|")[0] ?? "";
	const records: MediaSourceRecord[] = [];
	while (encoder.encode(yield* serializeMediaRecords(records)).length < WINDOW_BYTES) {
		if (!reader.bytes.length) {
			if (reader.eof) {
				return yield* anilistFailure("AniList JSON document is not closed");
			}
			yield* reader.more();
		}
		if (section) {
			const separated = arraySeparator;
			const framed = yield* frameImportBytes(
				(bytes, eof) => jsonArrayFrames(bytes, eof, true, true, separated),
				reader.bytes,
				reader.eof,
			);
			if (!framed.frames.length && !framed.closed) {
				yield* reader.more();
				continue;
			}
			const first = framed.frames[0];
			if (first) {
				const raw = yield* decodeUnknownJson(
					yield* decodeImportText(reader.bytes.subarray(first.start, first.end)),
				);
				records.push({
					raw,
					section,
					itemIndex,
					eventIndex: 0,
					key: String(itemIndex).padStart(16, "0"),
				});
				itemIndex++;
				reader.drop(first.end);
				arraySeparator = true;
			} else {
				reader.drop(framed.consumed);
				section = "";
				arraySeparator = false;
			}
			continue;
		}
		const ascii = new TextDecoder().decode(reader.bytes);
		const prefix = ascii.match(/^[\s,{]*(?:"([^"\\]+)"\s*:\s*|\})/);
		if (!prefix) {
			if (reader.eof) {
				return yield* anilistFailure("Invalid AniList JSON object");
			}
			yield* reader.more();
			continue;
		}
		if (!prefix[1]) {
			reader.drop(encoder.encode(prefix[0]).length);
			done = true;
			break;
		}
		const name = prefix[1];
		const prefixBytes = encoder.encode(prefix[0]).length;
		if (["lists", "reviews", "favourites"].includes(name)) {
			if (reader.bytes[prefixBytes] !== 91) {
				return yield* anilistFailure(`AniList ${name} must be an array`);
			}
			reader.drop(prefixBytes + 1);
			section = name;
			arraySeparator = false;
			continue;
		}
		const wrapped = new Uint8Array(reader.bytes.length - prefixBytes + 1);
		wrapped[0] = 91;
		wrapped.set(reader.bytes.subarray(prefixBytes), 1);
		const framed = yield* frameImportBytes(
			(bytes, eof) => jsonArrayFrames(bytes, eof, false, true, false, 1),
			wrapped,
			false,
		);
		const first = framed.frames[0];
		if (!first) {
			if (reader.eof) {
				return yield* anilistFailure("Incomplete AniList metadata");
			}
			yield* reader.more();
			continue;
		}
		const raw = yield* decodeUnknownJson(
			yield* decodeImportText(wrapped.subarray(first.start, first.end)),
		);
		if (name === "user") {
			records.push({ raw, itemIndex: 0, eventIndex: 0, section: "user", key: "!metadata" });
		}
		reader.drop(prefixBytes + first.end - 1);
	}
	if (done && (yield* decodeImportText(reader.bytes)).trim()) {
		return yield* anilistFailure("Unexpected data after AniList JSON");
	}
	return yield* writeMediaSourcePage(records, reader.bytes, {
		done,
		itemIndex,
		offset: reader.offset,
		header: section && arraySeparator ? `${section}|separator` : section,
	});
}, rejectUnreadableFile);

export const normalizeAnilist = Effect.fn(function* (input: MediaSourceInput) {
	const read = importRecordReader(MediaRawSourceRecord, WINDOW_BYTES);
	let offset = input.offset;
	let header = input.header;
	let done = false;
	let itemIndex = input.itemIndex;
	let state = header
		? yield* Schema.decodeEffect(Schema.fromJsonString(NormalizationState))(header)
		: {};
	const records: MediaSourceRecord[] = [];
	for (let count = 0; count < 20; count++) {
		const next = yield* read("records", offset);
		if (!next) {
			done = true;
			break;
		}
		const record = next.record;
		if (record.section === "user") {
			state = { user: record.raw };
			offset = next.next;
			itemIndex++;
			continue;
		}
		if (!record.section) {
			return yield* new ImportPipelineError({
				message: "AniList captured record is missing its section",
			});
		}
		const data = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
			user: state.user,
			[record.section]: [record.raw],
		});
		const result = yield* adaptAnilistExport(
			data,
			String(input.settings["timezone"]),
			input.importedAt,
		);
		records.push(...normalizeMediaRecords(result, record.itemIndex, "anilist"));
		offset = next.next;
		itemIndex++;
		if (encoder.encode(yield* serializeMediaRecords(records)).length >= WINDOW_BYTES) {
			break;
		}
	}
	header = yield* Schema.encodeEffect(Schema.fromJsonString(NormalizationState))(state);
	if (encoder.encode(header).length > 8192) {
		return yield* reject(catalogMessage("import-failure.too-large"));
	}
	return yield* sourceOutput({
		...(yield* writeSortedRecords(records)),
		done,
		offset,
		header,
		itemIndex,
	});
});
