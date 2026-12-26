import {
	genericImportActivityReference,
	genericImportCaptureReference,
	genericImportSealReference,
	genericImportWorkflowInputSchema,
	genericImportWorkflowResultSchema,
	importActivityOperation,
	type ImportSortedRun,
	importSortedRunSchema,
	importSummaryRecordCount,
	sortedImportRuns,
	sortedRunMergeOutputSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import {
	defineOperationReference,
	defineWorkflow,
	defineWorkflowReference,
	Effect,
	selectExecutable,
} from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import { catalogMessage } from "../../shared/messages.generated";
import { fitnessParsers } from "./references";
import {
	FitnessApplicationInput,
	FitnessApplicationOutput,
	FitnessMergeInput,
	type FitnessStageInput,
	type FitnessStageResult,
} from "./schemas";
import { FitnessSettingsInput, FitnessSettingsOutput } from "./settings";
import { fitnessImportSources } from "./sources";
import { fitnessImportUnits } from "./units";

const rowsUnit = catalogMessage("import-unit.rows");
const bytesUnit = catalogMessage("import-unit.bytes");

class FitnessWorkflowError extends Schema.TaggedError<
	FitnessWorkflowError,
	{ readonly brand: unique symbol }
>()("FitnessWorkflowError", { message: Schema.String }) {}

const applicationReference = defineWorkflowReference({
	input: FitnessApplicationInput,
	output: FitnessApplicationOutput,
	workflowSlug: "import-application",
});
const mergeReference = defineWorkflowReference({
	input: FitnessMergeInput,
	workflowSlug: "import-merge",
	output: sortedRunMergeOutputSchema,
});
const settingsReference = defineOperationReference({
	input: FitnessSettingsInput,
	output: FitnessSettingsOutput,
	operationSlug: "import.settings",
});

const checkpointSchema = Schema.Struct({
	page: Schema.Int,
	offset: Schema.Int,
	ordinal: Schema.Int,
	itemIndex: Schema.Int,
	header: Schema.String,
	advancedAt: Schema.String,
	normalizePage: Schema.Int,
	normalizePart: Schema.Int,
	normalizedRows: Schema.Int,
	settings: FitnessSettingsOutput,
	carry: Schema.NullOr(Schema.String),
	sourceSize: Schema.NullOr(Schema.Finite),
	sourceCarry: Schema.NullOr(Schema.String),
	sourceRun: Schema.NullOr(importSortedRunSchema),
	runs: Schema.Array(Schema.NullOr(importSortedRunSchema)),
	phase: Schema.Literals(["collection", "normalization", "application"]),
});
export default defineWorkflow({
	slug: "import",
	name: "Fitness import",
	checkpoint: checkpointSchema,
	importSources: fitnessImportSources,
	input: genericImportWorkflowInputSchema,
	output: genericImportWorkflowResultSchema,
	run: (input, step, checkpoint) =>
		Effect.gen(function* () {
			let expected: null | string = null;
			if (input.source === "hevy") {
				expected = "import.hevy";
			}
			if (input.source === "strong_app") {
				expected = "import.strong-app";
			}
			if (input.source === "open_scale") {
				expected = "import.open-scale";
			}
			if (
				!expected ||
				input.plan.operation !== "import" ||
				input.plan.selection["source-parser"] !== expected
			) {
				return yield* Effect.fail(
					new FitnessWorkflowError({
						message: "Fitness import plan does not match the admitted source",
					}),
				);
			}
			const parser = selectExecutable(fitnessParsers, input.plan.selection["source-parser"]);
			const settings =
				checkpoint?.settings ??
				(yield* step.activity("settings", settingsReference, {
					artifactHandle: input.sourcePayloadHandle,
				}));
			let ordinal = checkpoint?.ordinal ?? 64;
			let advancedAt = checkpoint?.advancedAt ?? input.command.occurredAt;
			const attribution = { runId: input.runId, command: input.command };
			const publish = (
				captureId: string,
				handle: string,
				phase: "collection" | "application",
				captureCheckpoint: { stage: string; offset: number },
			) =>
				Effect.gen(function* () {
					return yield* step.child(`capture:${captureId}`, genericImportCaptureReference, {
						...attribution,
						operation: {
							phase,
							handle,
							captureId,
							action: "capture",
							ordinal: ordinal++,
							checkpoint: captureCheckpoint,
						},
					});
				});
			const activity = (
				id: string,
				kind: "reading" | "writing" | "preparing",
				completed: number,
				state: "running" | "completed",
				unit: LocalMessage,
				advancement = `${completed}:${state}`,
			) =>
				Effect.gen(function* () {
					yield* step.child(`activity:${id}:${advancement}`, genericImportActivityReference, {
						...attribution,
						operation: importActivityOperation({
							id,
							kind,
							unit,
							state,
							completed,
							lastAdvancedAt: advancedAt,
						}),
					});
				});
			const stage = (id: string, stageInput: typeof FitnessStageInput.Type) =>
				Effect.gen(function* () {
					const result = yield* step.activity(id, parser, stageInput);
					advancedAt = result.advancedAt;
					return result;
				});
			let offset = checkpoint?.offset ?? 0;
			let itemIndex = checkpoint?.itemIndex ?? 0;
			let header = checkpoint?.header ?? "";
			const runs: Array<null | ImportSortedRun> = [...(checkpoint?.runs ?? [])];
			const sortedRuns = sortedImportRuns(runs, (merge) =>
				Effect.gen(function* () {
					const result = yield* step.child(`merge:${merge.prefix}`, mergeReference, {
						...attribution,
						...merge,
						ordinal,
						parser: parser.operationSlug,
					});
					ordinal = result.ordinal;
					advancedAt = result.advancedAt;
					return { pages: result.page, prefix: merge.prefix };
				}),
			);
			let sourceCarry = checkpoint?.sourceCarry ?? null;
			let sourceSize = checkpoint?.sourceSize ?? null;
			let sourceRun = checkpoint?.sourceRun ?? null;
			let carry = checkpoint?.carry ?? null;
			let normalizedRows = checkpoint?.normalizedRows ?? 0;
			const save = (
				phase: (typeof checkpointSchema.Type)["phase"],
				page: number,
				normalizePage: number,
				normalizePart: number,
			) =>
				step.save({
					page,
					runs,
					phase,
					carry,
					offset,
					header,
					ordinal,
					settings,
					itemIndex,
					sourceRun,
					advancedAt,
					sourceSize,
					sourceCarry,
					normalizePage,
					normalizePart,
					normalizedRows,
				});
			if (!checkpoint || checkpoint.phase === "collection") {
				if (!checkpoint) {
					yield* activity("collection", "reading", 0, "running", bytesUnit);
				}
				const page = checkpoint?.page ?? 0;
				const collected: typeof FitnessStageResult.Type = yield* stage(`collect:${page}`, {
					offset,
					header,
					itemIndex,
					size: sourceSize,
					action: "collect",
					carry: sourceCarry,
					...(sourceCarry
						? { ingestionArtifacts: { runId: input.runId, captures: { sourceCarry } } }
						: {}),
				});
				const handle = collected.chunkHandles[0];
				if (!handle) {
					return yield* Effect.fail(
						new FitnessWorkflowError({ message: "Fitness collection did not return a capture" }),
					);
				}
				const prefix = `source-${page}`;
				yield* publish(`${prefix}-0`, handle, "collection", {
					stage: "collection",
					offset: collected.offset,
				});
				sourceCarry = null;
				if (collected.carryFile) {
					const carryHandle = collected.chunkHandles[1];
					if (!carryHandle) {
						return yield* Effect.fail(
							new FitnessWorkflowError({ message: "Fitness source carry is missing" }),
						);
					}
					sourceCarry = `${prefix}-carry`;
					yield* publish(sourceCarry, carryHandle, "collection", {
						stage: "source-carry",
						offset: collected.offset,
					});
				}
				offset = collected.offset;
				itemIndex = collected.itemIndex;
				header = collected.header;
				sourceSize = collected.totalSize;
				yield* activity(
					"collection",
					"reading",
					offset,
					collected.done ? "completed" : "running",
					bytesUnit,
					`page-${page}`,
				);
				yield* sortedRuns.add({ prefix, pages: 1 }, `group-${page}`);
				if (collected.done) {
					sourceRun = yield* sortedRuns.finish("group-final");
					offset = 0;
					yield* activity("normalization", "preparing", 0, "running", rowsUnit);
					return yield* save("normalization", page + 1, 0, 0);
				}
				return yield* save("collection", page + 1, 0, 0);
			}
			if (checkpoint.phase === "normalization") {
				const page = checkpoint.normalizePage;
				if (sourceRun && page < sourceRun.pages) {
					const captureId = `${sourceRun.prefix}-${page}`;
					const part = checkpoint.normalizePart;
					const prefix = `normalized-${page}-${part}`;
					const id = `${prefix}-0`;
					const captures: Record<string, string> = { records: captureId };
					if (carry) {
						captures["carry"] = carry;
					}
					const result = yield* stage(`normalize:${id}`, {
						carry,
						offset,
						action: "normalize",
						timezone: settings.timezone,
						final: page === sourceRun.pages - 1,
						ingestionArtifacts: { captures, runId: input.runId },
					});
					const handle = result.chunkHandles[0];
					if (!handle) {
						return yield* Effect.fail(
							new FitnessWorkflowError({
								message: "Fitness normalization did not return a capture",
							}),
						);
					}
					yield* publish(id, handle, "collection", { stage: "normalized", offset: result.offset });
					carry = null;
					if (result.carryFile) {
						const carryHandle = result.chunkHandles[1];
						if (!carryHandle) {
							return yield* Effect.fail(
								new FitnessWorkflowError({ message: "Fitness normalization carry is missing" }),
							);
						}
						carry = `${id}-carry`;
						yield* publish(carry, carryHandle, "collection", {
							stage: "carry",
							offset: result.offset,
						});
					}
					yield* sortedRuns.add({ prefix, pages: 1 }, `order-${page}-${part}`);
					offset = result.offset;
					normalizedRows += result.itemIndex;
					yield* activity(
						"normalization",
						"preparing",
						normalizedRows,
						"running",
						rowsUnit,
						`${page}-${part}`,
					);
					if (result.done) {
						offset = 0;
						return yield* save("normalization", checkpoint.page, page + 1, 0);
					}
					return yield* save("normalization", checkpoint.page, page, part + 1);
				}
				return yield* save("application", checkpoint.page, checkpoint.normalizePage, 0);
			}
			const writes = yield* sortedRuns.finish("order-final");
			yield* activity("normalization", "preparing", itemIndex, "completed", rowsUnit);
			const recordKind = input.source === "open_scale" ? "measurements" : "workouts";
			const unit = fitnessImportUnits[recordKind];
			yield* activity("application", "writing", 0, "running", unit);
			const applied = writes
				? yield* step.child("application", applicationReference, {
						...attribution,
						page: 0,
						ordinal,
						batch: 0,
						offset: 0,
						recordKind,
						run: writes,
						completed: 0,
						issueLimit: 1000,
						parser: parser.operationSlug,
					})
				: null;
			const issues = applied?.issues ?? [];
			if (applied) {
				advancedAt = applied.advancedAt;
			}
			const sealed = yield* step.child("seal", genericImportSealReference, {
				...attribution,
				operation: { action: "seal" },
			});
			const completed = importSummaryRecordCount(sealed.summary, recordKind);
			yield* activity("application", "writing", completed, "completed", unit);
			return { output: { issues, summary: sealed.summary } };
		}),
});
