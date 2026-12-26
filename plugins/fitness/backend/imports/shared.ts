import { parseCsvText } from "@ryot-io/plugin-backend-sdk/csv";
import {
	collectImportPage,
	csvFraming,
	decodeImportText,
	importSourceBytes,
} from "@ryot-io/plugin-backend-sdk/import-source";
import {
	genericImportChunkSchema,
	type genericImportFailureSchema,
	genericImportItemIntents,
	genericImportWriteItemSchema,
	IMPORT_RECORD_MAX_BYTES,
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

import { catalogMessage } from "../../shared/messages.generated";
import { adaptHevyRows, hevyWorkoutKey } from "./hevy";
import { fitnessFailureOperationId } from "./identity";
import { toMeasurementWriteItem } from "./measurement";
import { adaptOpenScaleRow } from "./open-scale";
import type { FitnessStageInput, FitnessStageOutput } from "./schemas";
import { FitnessRecord } from "./schemas";
import { adaptStrongAppRows, strongAppWorkoutKey } from "./strong-app";
import { fitnessImportUnits } from "./units";
import { toWorkoutWriteItem } from "./workout";

const PAGE_BYTES = 512 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const output = Effect.fn(function* (fields: Partial<typeof FitnessStageOutput.Type>) {
	return {
		offset: 0,
		header: "",
		done: false,
		itemIndex: 0,
		totalSize: 0,
		leftOffset: 0,
		rightOffset: 0,
		chunkFiles: [],
		leftDone: false,
		carryFile: null,
		rightDone: false,
		advancedAt: DateTime.formatIso(yield* DateTime.now),
		...fields,
	};
});

const compare = (left: FitnessRecord, right: FitnessRecord) =>
	compareCodeUnits(left.key, right.key) || left.itemIndex - right.itemIndex;

const fitnessImportFailure = (message: string) => new ImportPipelineError({ message });
const groupJson = Schema.fromJsonString(Schema.Array(FitnessRecord));
const encodeGroup = Schema.encodeEffect(groupJson);
const encodeItem = Schema.encodeEffect(Schema.fromJsonString(genericImportWriteItemSchema));
const encodeChunk = Schema.encodeEffect(Schema.fromJsonString(genericImportChunkSchema));
const serialize = importRecordSerializer(FitnessRecord);

const collect = Effect.fn(
	function* (source: string, input: Extract<typeof FitnessStageInput.Type, { action: "collect" }>) {
		const page = yield* collectImportPage({
			serialize,
			frame: csvFraming,
			offset: input.offset,
			pageBytes: PAGE_BYTES,
			eof: input.size !== null && input.offset === input.size,
			read: importSourceBytes({ key: "uploadToken", length: PAGE_BYTES }),
			carry: input.carry === null ? new Uint8Array() : yield* readImportCapture("sourceCarry"),
			state: {
				header: input.header,
				itemIndex: input.itemIndex,
				headerPending: input.offset === 0,
			},
			take: Effect.fnUntraced(function* (frame, state) {
				const text = yield* decodeImportText(frame);
				if (state.headerPending) {
					const header = text.trim();
					if (encoder.encode(header).length > 8192) {
						return yield* reject(catalogMessage("import-failure.unreadable-file"));
					}
					if (!header) {
						return yield* reject(catalogMessage("import-failure.empty-file"));
					}
					return { records: [], state: { ...state, header, headerPending: false } };
				}
				const row = parseCsvText(`${state.header}\n${text}`).rows[0];
				if (!row) {
					return { state, records: [] };
				}
				let key = String(state.itemIndex).padStart(12, "0");
				if (source === "hevy") {
					key = hevyWorkoutKey(row);
				}
				if (source === "strong_app") {
					key = strongAppWorkoutKey(row);
				}
				return {
					state: { ...state, itemIndex: state.itemIndex + 1 },
					records: [{ key, row, failures: [], itemIndex: state.itemIndex }],
				};
			}),
		});
		if (page.state.headerPending) {
			return yield* reject(catalogMessage("import-failure.empty-file"));
		}
		const carryFile = page.tail.length ? "source-carry.bin" : null;
		const chunks: Array<{ name: string; contents: string | Uint8Array }> = [
			{ name: "records.jsonl", contents: yield* serialize(page.records.sort(compare)) },
		];
		if (carryFile) {
			chunks.push({ name: carryFile, contents: page.tail });
		}
		return yield* output({
			...(yield* writeImportCapture(chunks)),
			carryFile,
			offset: page.offset,
			header: page.state.header,
			itemIndex: page.state.itemIndex,
			done: page.eof && !page.tail.length,
			totalSize: page.size ?? input.size ?? 0,
		});
	},
	Effect.mapError((error) =>
		error instanceof ImportPipelineError
			? new OperationRejectedError({ reason: catalogMessage("import-failure.unreadable-file") })
			: error,
	),
);

const merge = Effect.fn(function* (
	input: Extract<typeof FitnessStageInput.Type, { action: "merge" }>,
) {
	const { contents, ...merged } = yield* mergeImportRecords({
		compare,
		pageBytes: PAGE_BYTES,
		record: FitnessRecord,
		leftFinal: input.leftFinal,
		leftOffset: input.leftOffset,
		rightFinal: input.rightFinal,
		rightOffset: input.rightOffset,
	});
	return yield* output({
		...(yield* writeImportCapture([{ contents, name: "records.jsonl" }])),
		...merged,
	});
});

const normalize = Effect.fn(function* (
	source: string,
	input: Extract<typeof FitnessStageInput.Type, { action: "normalize" }>,
) {
	const readRecord = importRecordReader(FitnessRecord, PAGE_BYTES);
	let offset = input.offset;
	let group: FitnessRecord[] = [];
	let groupBytes = 2;
	if (input.carry !== null) {
		const bytes = yield* readImportCapture("carry");
		group = (yield* Schema.decodeEffect(groupJson)(decoder.decode(bytes))).slice();
		groupBytes = bytes.length;
	}
	const records: FitnessRecord[] = [];
	let normalizedRows = 0;
	const flush = Effect.fnUntraced(function* () {
		if (!group.length) {
			return;
		}
		normalizedRows += group.length;
		const rows = group.flatMap((record) =>
			record.row ? [{ row: record.row, itemIndex: record.itemIndex }] : [],
		);
		const openScaleRow = rows[0];
		const { item, failures, writeItem } = (() => {
			if (source === "open_scale") {
				const adapted =
					openScaleRow === undefined
						? { failures: [] }
						: adaptOpenScaleRow(openScaleRow, Object.keys(openScaleRow.row), input.timezone);
				return {
					item: adapted.item,
					failures: adapted.failures,
					writeItem: adapted.item && toMeasurementWriteItem(adapted.item),
				};
			}
			const adapted =
				source === "hevy"
					? adaptHevyRows(rows, input.timezone)
					: adaptStrongAppRows(rows, input.timezone);
			return {
				item: adapted.item,
				failures: adapted.failures,
				writeItem: adapted.item && toWorkoutWriteItem(adapted.item),
			};
		})();
		const recordKind = source === "open_scale" ? "measurements" : "workouts";
		for (const failure of failures) {
			const failureKind = "recordKind" in failure ? failure.recordKind : recordKind;
			records.push({
				itemIndex: failure.itemIndex,
				key: String(failure.itemIndex).padStart(12, "0"),
				failures: [
					{
						...failure,
						recordKind: failureKind,
						unit: fitnessImportUnits[failureKind],
						operationId: fitnessFailureOperationId(failure),
					},
				],
			});
		}
		if (item !== undefined && writeItem !== undefined) {
			if (
				genericImportItemIntents(writeItem).length > 1000 ||
				encoder.encode(yield* encodeItem(writeItem)).length > IMPORT_RECORD_MAX_BYTES
			) {
				records.push({
					itemIndex: item.itemIndex,
					key: String(item.itemIndex).padStart(12, "0"),
					failures: [
						{
							recordKind,
							itemIndex: item.itemIndex,
							sourceLabel: item.sourceLabel,
							stage: "input_transformation",
							unit: fitnessImportUnits[recordKind],
							sourceIdentifier: item.sourceIdentifier,
							operationId: fitnessFailureOperationId(item),
							detail: catalogMessage("import-failure.too-large"),
						},
					],
				});
			} else {
				records.push({
					failures: [],
					item: writeItem,
					itemIndex: item.itemIndex,
					key: String(item.itemIndex).padStart(12, "0"),
				});
			}
		}
		group = [];
		groupBytes = 2;
	});
	let readBytes = 0;
	let done = false;
	while (readBytes < PAGE_BYTES) {
		const next = yield* readRecord("records", offset);
		if (!next) {
			done = true;
			if (input.final) {
				yield* flush();
			}
			break;
		}
		if (group.length && group[0]?.key !== next.record.key) {
			yield* flush();
		}
		groupBytes += next.next - offset - (group.length ? 0 : 1);
		group.push(next.record);
		if (groupBytes > IMPORT_RECORD_MAX_BYTES) {
			return yield* fitnessImportFailure("Fitness workout exceeds 3 MiB");
		}
		readBytes += next.next - offset;
		offset = next.next;
	}
	records.sort(compare);
	const chunks = [{ name: "records.jsonl", contents: yield* serialize(records) }];
	const carryFile = group.length ? "carry.json" : null;
	if (carryFile) {
		chunks.push({ name: carryFile, contents: yield* encodeGroup(group) });
	}
	const manifest = yield* writeImportCapture(chunks);
	return yield* output({ ...manifest, done, offset, carryFile, itemIndex: normalizedRows });
});

const application = Effect.fn(function* (
	input: Extract<typeof FitnessStageInput.Type, { action: "application" }>,
) {
	const readRecord = importRecordReader(FitnessRecord, PAGE_BYTES);
	let offset = input.offset;
	const items: Array<typeof genericImportWriteItemSchema.Type> = [];
	const failures: Array<typeof genericImportFailureSchema.Type> = [];
	let operations = 0;
	let bytes = 0;
	let done = false;
	for (;;) {
		const next = yield* readRecord("records", offset);
		if (!next) {
			done = true;
			break;
		}
		const item = next.record.item;
		const count = item ? genericImportItemIntents(item).length : next.record.failures.length;
		if (count > 1000) {
			return yield* fitnessImportFailure("Fitness workout exceeds 1000 operations");
		}
		if (
			(items.length || failures.length) &&
			(items.length >= 50 ||
				failures.length + next.record.failures.length > 100 ||
				operations + count > 1000 ||
				bytes + next.next - offset > IMPORT_RECORD_MAX_BYTES)
		) {
			break;
		}
		if (item) {
			items.push(item);
		}
		failures.push(...next.record.failures);
		operations += count;
		bytes += next.next - offset;
		offset = next.next;
	}
	const chunk = yield* Schema.decodeEffect(genericImportChunkSchema)({ items, failures });
	const manifest = yield* writeImportCapture([
		{ name: "application.json", contents: yield* encodeChunk(chunk) },
	]);
	return yield* output({ ...manifest, done, offset });
});

export const runFitnessStage = Effect.fn(function* (
	source: string,
	input: typeof FitnessStageInput.Type,
) {
	switch (input.action) {
		case "merge":
			return yield* merge(input);
		case "collect":
			return yield* collect(source, input);
		case "normalize":
			return yield* normalize(source, input);
		case "application":
			return yield* application(input);
		default:
			return yield* fitnessImportFailure("Unsupported Fitness ingestion stage");
	}
});
