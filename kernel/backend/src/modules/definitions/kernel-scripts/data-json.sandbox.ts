import {
	genericImportApplyReference,
	genericImportCaptureReference,
	genericImportSealReference,
	genericImportWorkflowInputSchema,
	genericImportWorkflowResultSchema,
} from "@ryot-app/plugin-backend-sdk/imports";
import {
	defineManifest,
	defineScriptReference,
	defineWorkflow,
	Effect,
	Schema,
} from "@ryot-app/plugin-backend-sdk/workflow";

export const manifest = defineManifest({
	kind: "workflow",
	name: "Data JSON import",
	slug: "workflow.data-json",
});

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Where a page starts: a byte offset into the prepared records, and how many records and failures came before. */
export const DataJsonChunksInput = Schema.Struct({
	offset: count,
	records: count,
	failures: count,
});

const DataJsonChunksResult = Schema.Struct({
	...DataJsonChunksInput.fields,
	done: Schema.Boolean,
	chunkHandles: Schema.Array(Schema.String),
});

const chunksReference = defineScriptReference({
	input: DataJsonChunksInput,
	output: DataJsonChunksResult,
	scriptSlug: "import.data-json-chunks",
});

class DataJsonImportError extends Schema.TaggedError<
	DataJsonImportError,
	{ readonly brand: unique symbol }
>()("DataJsonImportError", { message: Schema.String }) {}

const checkpointSchema = Schema.Struct({ ...DataJsonChunksInput.fields, ordinal: count });

/**
 * Imports a prepared data document: each step writes one page of chunks and applies them in order,
 * so a record's run keys are committed before a later chunk names them; the last step seals the run.
 */
export default defineWorkflow({
	manifest,
	checkpoint: checkpointSchema,
	input: genericImportWorkflowInputSchema,
	output: genericImportWorkflowResultSchema,
	run: (input, step, checkpoint) =>
		Effect.gen(function* () {
			const attribution = { runId: input.runId, command: input.command };
			const start = checkpoint ?? { offset: 0, records: 0, ordinal: 0, failures: 0 };
			const page = yield* step.activity(`chunks:${start.offset}`, chunksReference, {
				offset: start.offset,
				records: start.records,
				failures: start.failures,
			});
			const chunks = page.chunkHandles.map((handle, index) => ({
				handle,
				ordinal: start.ordinal + index,
				id: `data-${start.ordinal + index}`,
			}));
			const captured = yield* Effect.all(
				chunks.map(({ id, handle, ordinal }) =>
					step.child(`capture:${id}`, genericImportCaptureReference, {
						...attribution,
						operation: {
							handle,
							ordinal,
							captureId: id,
							checkpoint: null,
							action: "capture",
							phase: "application",
						},
					}),
				),
				{ concurrency: "unbounded" },
			);
			for (const [index, { id, ordinal }] of chunks.entries()) {
				const capture = captured[index];
				if (capture === undefined) {
					return yield* Effect.fail(
						new DataJsonImportError({ message: "A chunk was not captured" }),
					);
				}
				yield* step.child(`apply:${id}`, genericImportApplyReference, {
					...attribution,
					operation: {
						ordinal,
						batchId: id,
						captureId: id,
						action: "apply",
						inputFingerprint: capture.inputFingerprint,
					},
				});
			}
			const ordinal = start.ordinal + chunks.length;
			if (!page.done) {
				return yield* step.save({
					ordinal,
					offset: page.offset,
					records: page.records,
					failures: page.failures,
				});
			}
			const sealed = yield* step.child("seal", genericImportSealReference, {
				...attribution,
				operation: { action: "seal" },
			});
			return { output: { issues: [], summary: sealed.summary } };
		}),
});
