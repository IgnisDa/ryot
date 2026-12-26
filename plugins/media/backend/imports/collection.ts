import { parseCsvText } from "@ryot-io/plugin-backend-sdk/csv";
import { readArtifactRange } from "@ryot-io/plugin-backend-sdk/filesystem";
import {
	collectImportPage,
	csvFraming,
	decodeImportText,
	importSourceBytes,
	jsonArrayFrames,
	xmlElementFraming,
} from "@ryot-io/plugin-backend-sdk/import-source";
import {
	ImportPipelineError,
	importRecordReader,
	importRecordSerializer,
	mergeImportRecords,
	readImportCapture,
	writeImportCapture,
} from "@ryot-io/plugin-backend-sdk/imports";
import { OperationRejectedError, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { DateTime, Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { compareCodeUnits } from "@ryot-io/plugin-kit/schema";

import { consumptionEventSlugs } from "../../shared/consumption-projection";
import { mediaEventOperationId } from "../../shared/media-history";
import { catalogMessage } from "../../shared/messages.generated";
import {
	type MediaSourceInput,
	type MediaSourceOutput,
	MediaSourceRecord,
} from "./collection-schemas";
import { importEntityRefIdentifier } from "./groups";
import {
	mediaAssociationOperationId,
	mediaCopyOperationId,
	mediaMembershipOperationId,
	mediaShortVideosOperationId,
	mediaSourceFailureOperationId,
	mediaSourceRecordId,
} from "./identity";
import type { MediaImportAdapterFailure, MediaIntegrationAdapterResult } from "./schemas";

export const WINDOW_BYTES = 256 * 1024;
const encoder = new TextEncoder();
export const decodeUnknownJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Reports a file whose text or structure can't be read as one the person can export again. */
export const rejectUnreadableFile = <Success, Failure, Requirements>(
	collected: Effect.Effect<Success, Failure, Requirements>,
) =>
	collected.pipe(
		Effect.mapError((error) =>
			error instanceof ImportPipelineError || Schema.isSchemaError(error)
				? new OperationRejectedError({ reason: catalogMessage("import-failure.unreadable-file") })
				: error,
		),
	);

export const sourceOutput = Effect.fn(function* (fields: Partial<typeof MediaSourceOutput.Type>) {
	return {
		offset: 0,
		header: "",
		done: false,
		itemIndex: 0,
		fileIndex: 0,
		leftOffset: 0,
		eventOffset: 0,
		rightOffset: 0,
		chunkFiles: [],
		carryFile: null,
		leftDone: false,
		rightDone: false,
		advancedAt: DateTime.formatIso(yield* DateTime.now),
		...fields,
	};
});
export const compareMediaRecords = (left: MediaSourceRecord, right: MediaSourceRecord) => {
	const leftMembership = left.group && !left.group.events.length ? (left.dedupKey ?? "") : "";
	const rightMembership = right.group && !right.group.events.length ? (right.dedupKey ?? "") : "";
	return (
		compareCodeUnits(left.key, right.key) ||
		(left.group?.events[0] ? Date.parse(left.group.events[0].occurredAt) : -8640000000000000) -
			(right.group?.events[0] ? Date.parse(right.group.events[0].occurredAt) : -8640000000000000) ||
		compareCodeUnits(leftMembership, rightMembership) ||
		left.itemIndex - right.itemIndex ||
		left.eventIndex - right.eventIndex
	);
};
export const serializeMediaRecords = importRecordSerializer(MediaSourceRecord);

export const writeSortedRecords = Effect.fnUntraced(function* (records: MediaSourceRecord[]) {
	return yield* writeImportCapture([
		{
			name: "records.jsonl",
			contents: yield* serializeMediaRecords(records.sort(compareMediaRecords)),
		},
	]);
});

export const readRecordWindow = Effect.fnUntraced(function* <Type, Encoded, Failure, Requirements>(
	schema: Schema.Codec<Type, Encoded>,
	start: { readonly offset: number; readonly itemIndex: number },
	map: (record: Type) => Effect.Effect<null | MediaSourceRecord, Failure, Requirements>,
) {
	const read = importRecordReader(schema, WINDOW_BYTES);
	let offset = start.offset;
	let itemIndex = start.itemIndex;
	let done = false;
	const records: MediaSourceRecord[] = [];
	let bytes = 0;
	for (let count = 0; count < 100; count++) {
		const next = yield* read("records", offset);
		if (!next) {
			done = true;
			break;
		}
		offset = next.next;
		itemIndex++;
		const record = yield* map(next.record);
		if (record === null) {
			continue;
		}
		records.push(record);
		bytes += encoder.encode(yield* serializeMediaRecords([record])).length;
		if (bytes >= WINDOW_BYTES) {
			break;
		}
	}
	return { done, offset, records, itemIndex };
});

export const normalizeMediaFailure = (
	failure: MediaImportAdapterFailure,
	eventIndexBase = 0,
	ordinal = 0,
): MediaSourceRecord => {
	const { itemIndex } = failure;
	const operationId = mediaSourceFailureOperationId(itemIndex, eventIndexBase, ordinal);
	return {
		itemIndex,
		operationId,
		eventIndex: 0,
		failure: { ...failure, operationId },
		key: `~failure:${String(itemIndex).padStart(16, "0")}`,
	};
};

export const normalizeMediaRecords = (
	result: MediaIntegrationAdapterResult,
	itemIndex: number,
	source: string,
	eventIndexBase = 0,
	sourceRuns: "import" | "retain" = "import",
): MediaSourceRecord[] => {
	const records: MediaSourceRecord[] = [];
	for (const group of result.entityGroups) {
		const ref = group.entityRef;
		const key =
			source === "netflix" && ref.kind === "unresolved" && ref.identifierType === "netflix-title"
				? JSON.stringify(["netflix-title", ref.identifierValue])
				: JSON.stringify([
						ref.entitySchemaSlug,
						ref.kind === "resolved" ? ref.providerSlug : ref.identifierType,
						importEntityRefIdentifier(ref),
					]);
		const originalIndex = itemIndex + group.itemIndex;
		const { copies, ...media } = group;
		for (const [copyIndex, copy] of (copies ?? []).entries()) {
			const operationId = mediaCopyOperationId(copy);
			records.push({
				key,
				operationId,
				eventIndex: copyIndex,
				itemIndex: originalIndex,
				dedupKey: JSON.stringify(["copy", source, copy.sourceId]),
				group: {
					...media,
					events: [],
					itemIndex: originalIndex,
					collectionMemberships: [],
					copies: [{ ...copy, operationId }],
				},
			});
		}
		for (const [eventIndex, membership] of group.collectionMemberships.entries()) {
			records.push({
				key,
				eventIndex,
				itemIndex: originalIndex,
				dedupKey: JSON.stringify(["membership", key, membership.collectionName]),
				operationId: mediaMembershipOperationId(originalIndex, membership.collectionName),
				group: {
					...media,
					events: [],
					itemIndex: originalIndex,
					collectionMemberships: [membership],
				},
			});
		}
		if (!group.events.length && !group.collectionMemberships.length && !copies?.length) {
			records.push({
				key,
				eventIndex: 0,
				itemIndex: originalIndex,
				dedupKey: JSON.stringify(["association", key, null]),
				operationId: mediaAssociationOperationId(originalIndex),
				group: { ...media, events: [], itemIndex: originalIndex },
			});
		}
		for (const [localEventIndex, event] of group.events.entries()) {
			const eventIndex = eventIndexBase + localEventIndex;
			const attribution = event.attribution ?? {
				sourceLabel: ref.sourceLabel,
				recordId: mediaSourceRecordId(originalIndex),
				sourceIdentifier: source === "netflix" ? ref.sourceLabel : importEntityRefIdentifier(ref),
			};
			const operationId = event.operationId ?? mediaEventOperationId(originalIndex, eventIndex);
			const independent =
				event.eventSchemaSlug === "complete" || event.eventSchemaSlug === "item-complete";
			const original = event.properties["sourceRun"];
			const sourceRun =
				source === "trakt" &&
				typeof original === "string" &&
				original.startsWith("occurrence:trakt:")
					? original
					: JSON.stringify([
							originalIndex,
							event.properties["sourceRun"] ?? (independent ? eventIndex : "baseline"),
						]);
			const properties =
				sourceRuns === "import" &&
				consumptionEventSlugs.some((slug) => slug === event.eventSchemaSlug)
					? { ...event.properties, sourceRun }
					: event.properties;
			records.push({
				key,
				eventIndex,
				operationId,
				itemIndex: originalIndex,
				group: {
					...media,
					itemIndex: originalIndex,
					collectionMemberships: [],
					events: [
						{ ...event, properties, attribution, operationId, sourceItemIndex: originalIndex },
					],
				},
			});
		}
	}
	for (const [eventIndex, shortVideos] of (result.shortVideos ?? []).entries()) {
		records.push({
			itemIndex,
			eventIndex,
			shortVideos,
			operationId: mediaShortVideosOperationId(shortVideos),
			key: JSON.stringify(["short-videos", shortVideos.app, shortVideos.calendarDate]),
		});
	}
	const failureOrdinals = new Map<number, number>();
	for (const failure of result.failures) {
		const originalIndex = itemIndex + failure.itemIndex;
		const ordinal = failureOrdinals.get(originalIndex) ?? 0;
		failureOrdinals.set(originalIndex, ordinal + 1);
		records.push(
			normalizeMediaFailure({ ...failure, itemIndex: originalIndex }, eventIndexBase, ordinal),
		);
	}
	return records.sort(compareMediaRecords);
};

export const readMediaCarry = (input: MediaSourceInput) =>
	input.ingestionArtifacts?.captures["carry"]
		? readImportCapture("carry")
		: Effect.succeed(new Uint8Array());

export const writeMediaSourcePage = Effect.fn(function* (
	records: MediaSourceRecord[],
	tail: Uint8Array,
	fields: Partial<typeof MediaSourceOutput.Type>,
) {
	const chunks: Array<{ name: string; contents: string | Uint8Array }> = [
		{
			name: "records.jsonl",
			contents: yield* serializeMediaRecords(records.sort(compareMediaRecords)),
		},
	];
	if (tail.length) {
		chunks.push({ contents: tail, name: "carry.bin" });
	}
	return yield* sourceOutput({
		...(yield* writeImportCapture(chunks)),
		...fields,
		carryFile: tail.length ? "carry.bin" : null,
	});
});

const mediaSourceBytes = (input: MediaSourceInput, key: string) =>
	importSourceBytes({ key, entry: input.entry, length: WINDOW_BYTES });

type MediaTake = {
	readonly itemIndex: number;
	readonly eventOffset: number;
	readonly records: MediaSourceRecord[];
	readonly result: MediaIntegrationAdapterResult & { readonly nextEventOffset?: number };
};

const takeMediaFrame = <State extends { readonly itemIndex: number; readonly eventOffset: number }>(
	state: State,
	taken: Omit<MediaTake, "itemIndex" | "eventOffset">,
) => {
	const eventOffset = taken.result.failures.length ? 0 : (taken.result.nextEventOffset ?? 0);
	return eventOffset
		? { resume: true, records: taken.records, state: { ...state, eventOffset } }
		: { records: taken.records, state: { ...state, eventOffset, itemIndex: state.itemIndex + 1 } };
};

export const collectMediaCsv = Effect.fn(function* (
	source: string,
	input: MediaSourceInput,
	adapt: (
		text: string,
		eventOffset: number,
	) => { nextEventOffset?: number } & MediaIntegrationAdapterResult,
	missingColumns: (headers: ReadonlyArray<string>) => ReadonlyArray<string>,
	artifactKey?: string,
	mapRecord?: (text: string, itemIndex: number) => MediaSourceRecord[],
) {
	const page = yield* collectImportPage({
		frame: csvFraming,
		offset: input.offset,
		pageBytes: WINDOW_BYTES,
		serialize: serializeMediaRecords,
		carry: yield* readMediaCarry(input),
		read: mediaSourceBytes(input, artifactKey ?? "uploadToken"),
		state: {
			header: input.header,
			itemIndex: input.itemIndex,
			headerPending: !input.header,
			eventOffset: input.eventOffset ?? 0,
		},
		take: Effect.fnUntraced(function* (frame, state) {
			const text = yield* decodeImportText(frame);
			if (state.headerPending) {
				const header = text.trim();
				if (encoder.encode(header).length > 8192) {
					return yield* reject(catalogMessage("import-failure.too-large"));
				}
				const missing = missingColumns(parseCsvText(header).headers);
				if (missing.length) {
					return yield* reject(
						catalogMessage("import-failure.missing-columns", { columns: missing.join(", ") }),
					);
				}
				return { records: [], state: { ...state, header, headerPending: false } };
			}
			if (!text.trim()) {
				return { state, records: [] };
			}
			const row = `${state.header}\n${text}`;
			const result = adapt(row, state.eventOffset);
			return takeMediaFrame(state, {
				result,
				records: mapRecord
					? mapRecord(row, state.itemIndex)
					: normalizeMediaRecords(result, state.itemIndex, source, state.eventOffset),
			});
		}),
	});
	if (page.state.headerPending) {
		return yield* reject(catalogMessage("import-failure.empty-file"));
	}
	return yield* writeMediaSourcePage(page.records, page.tail, {
		offset: page.offset,
		header: page.state.header,
		fileIndex: input.fileIndex,
		itemIndex: page.state.itemIndex,
		eventOffset: page.state.eventOffset,
		done: page.eof && !page.tail.length,
	});
}, rejectUnreadableFile);

export const mergeMediaRecords = Effect.fn(function* (input: MediaSourceInput) {
	const { contents, ...merged } = yield* mergeImportRecords({
		pageBytes: WINDOW_BYTES,
		record: MediaSourceRecord,
		compare: compareMediaRecords,
		leftOffset: input.leftOffset ?? 0,
		rightOffset: input.rightOffset ?? 0,
		leftFinal: input.leftFinal ?? false,
		rightFinal: input.rightFinal ?? false,
	});
	return yield* sourceOutput({
		...(yield* writeImportCapture([{ contents, name: "records.jsonl" }])),
		...merged,
	});
});

const JSON_CLOSED = "closed";
const JSON_OPENED = "opened";

type MediaJsonState = {
	readonly context: string;
	readonly itemIndex: number;
	readonly eventOffset: number;
};

const collectJsonRows = Effect.fnUntraced(function* (
	input: MediaSourceInput,
	artifactKey: string,
	readRow: (
		row: unknown,
		state: MediaJsonState,
	) => Effect.Effect<
		{ resume?: boolean; state: MediaJsonState; records: MediaSourceRecord[] },
		OperationRejectedError
	>,
) {
	const read = mediaSourceBytes(input, artifactKey);
	if (input.header === JSON_CLOSED) {
		const range = yield* read(input.offset);
		if (range.bytes.some((byte) => ![9, 10, 13, 32].includes(byte))) {
			return yield* reject(catalogMessage("import-failure.unreadable-file"));
		}
		return yield* writeMediaSourcePage([], new Uint8Array(), {
			header: JSON_CLOSED,
			done: range.next === null,
			itemIndex: input.itemIndex,
			fileIndex: input.fileIndex,
			offset: input.offset + range.bytes.length,
		});
	}
	const opened = !!input.header;
	const expectSeparator = opened && !(input.eventOffset ?? 0);
	const initial: MediaJsonState = {
		itemIndex: input.itemIndex,
		eventOffset: input.eventOffset ?? 0,
		context: input.header.slice(JSON_OPENED.length),
	};
	const page = yield* collectImportPage({
		read,
		state: initial,
		offset: input.offset,
		pageBytes: WINDOW_BYTES,
		serialize: serializeMediaRecords,
		carry: yield* readMediaCarry(input),
		take: (frame, state) =>
			decodeImportText(frame).pipe(
				Effect.flatMap(decodeUnknownJson),
				Effect.flatMap((row) => readRow(row, state)),
			),
		frame: (bytes, eof) =>
			bytes.length || eof
				? jsonArrayFrames(bytes, eof, opened, false, expectSeparator)
				: { frames: [], consumed: 0, closed: false },
	});
	return yield* writeMediaSourcePage(page.records, page.tail, {
		offset: page.offset,
		fileIndex: input.fileIndex,
		itemIndex: page.state.itemIndex,
		eventOffset: page.state.eventOffset,
		done: page.eof && page.closed && page.allConsumed,
		header: page.closed && page.allConsumed ? JSON_CLOSED : `${JSON_OPENED}${page.state.context}`,
	});
}, rejectUnreadableFile);

export const collectMediaJson = (
	source: string,
	input: MediaSourceInput,
	adapt: (
		rows: unknown[],
		eventOffset: number,
	) => { nextEventOffset?: number } & MediaIntegrationAdapterResult,
) =>
	collectJsonRows(input, "uploadToken", (row, state) => {
		const result = adapt([row], state.eventOffset);
		return Effect.succeed(
			takeMediaFrame(state, {
				result,
				records: normalizeMediaRecords(result, state.itemIndex, source, state.eventOffset),
			}),
		);
	});

/** Collects each row of a JSON array on its own; a returned `context` is handed to the next row. */
export const collectMediaJsonRecords = (
	input: MediaSourceInput,
	artifactKey: string,
	mapRow: (
		row: unknown,
		itemIndex: number,
		context: string,
	) => Effect.Effect<
		{ readonly context?: string; readonly records: MediaSourceRecord[] },
		OperationRejectedError
	>,
) =>
	collectJsonRows(input, artifactKey, (row, state) =>
		mapRow(row, state.itemIndex, state.context).pipe(
			Effect.map(({ records, context = state.context }) => ({
				records,
				state: { ...state, context, itemIndex: state.itemIndex + 1 },
			})),
		),
	);

export const collectMediaXml = Effect.fn(function* (
	input: MediaSourceInput,
	adapt: (xml: string) => MediaIntegrationAdapterResult,
) {
	const key = input.fileIndex === 0 ? "animeUploadToken" : "mangaUploadToken";
	const tag = input.fileIndex === 0 ? "anime" : "manga";
	const signature = yield* readArtifactRange(0, 2, key);
	const page = yield* collectImportPage({
		offset: input.offset,
		pageBytes: WINDOW_BYTES,
		serialize: serializeMediaRecords,
		carry: yield* readMediaCarry(input),
		state: { itemIndex: input.itemIndex },
		frame: xmlElementFraming(tag, "myanimelist"),
		read: importSourceBytes({
			key,
			length: WINDOW_BYTES,
			gzip: signature.bytes[0] === 31 && signature.bytes[1] === 139,
		}),
		take: (frame, state) =>
			decodeImportText(frame).pipe(
				Effect.map((text) => ({
					state: { itemIndex: state.itemIndex + 1 },
					records: normalizeMediaRecords(
						adapt(`<myanimelist>${text}</myanimelist>`),
						state.itemIndex,
						"myanimelist",
					),
				})),
			),
	});
	const finished = page.allConsumed && (page.eof || page.closed);
	if (finished && !page.closed) {
		return yield* reject(catalogMessage("import-failure.unreadable-file"));
	}
	const tail = finished ? new Uint8Array() : page.tail;
	return yield* writeMediaSourcePage(page.records, tail, {
		header: "",
		offset: page.offset,
		fileIndex: input.fileIndex,
		itemIndex: page.state.itemIndex,
		done: page.closed && !tail.length,
	});
}, rejectUnreadableFile);
