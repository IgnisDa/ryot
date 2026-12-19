import {
	genericImportActivityReference,
	genericImportSealReference,
	genericImportWorkflowInputSchema,
	genericImportWorkflowResultSchema,
	importActivityOperation,
	importSortedRunSchema,
	integrationConfirmationWorkflowInputSchema,
	integrationConfirmationWorkflowResultSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import {
	defineOperationReference,
	defineWorkflow,
	defineWorkflowReference,
	Effect,
	selectExecutable,
} from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";

import {
	authoritativeMediaInventoryAdapters,
	inventoryReconcileInput,
	inventoryReconcileOutput,
} from "../integrations/inventory/reconciliation";
import { mediaSourceIntegrationProviders } from "../integrations/providers";
import { MediaWorkflowError } from "./batch";
import {
	MediaApplicationInput,
	MediaApplicationOutput,
	MediaIntegrationCollectionInput,
	MediaIntegrationCollectionOutput,
} from "./process";
import { mediaControl, mediaIntegrations } from "./references";
import { appendMediaIssues } from "./reports";
import { mediaSortedRuns } from "./sorted-runs";

const definitionSlug = "integration";

const application = defineWorkflowReference({
	input: MediaApplicationInput,
	output: MediaApplicationOutput,
	workflowSlug: "media-integration-segment",
});
const collection = defineWorkflowReference({
	input: MediaIntegrationCollectionInput,
	output: MediaIntegrationCollectionOutput,
	workflowSlug: "media-integration-segment",
});
const reconcile = defineOperationReference({
	input: inventoryReconcileInput,
	output: inventoryReconcileOutput,
	operationSlug: "integration.reconcile-inventory",
});

const checkpointSchema = Schema.Struct({
	ordinal: Schema.Int,
	segment: Schema.Int,
	collectionPage: Schema.Int,
	incomplete: Schema.Boolean,
	integrationContext: Schema.Unknown,
	carry: Schema.NullOr(Schema.String),
	integrationScriptSlug: Schema.String,
	run: Schema.NullOr(importSortedRunSchema),
	application: Schema.NullOr(MediaApplicationOutput),
	issues: genericImportWorkflowResultSchema.fields.issues,
	runs: Schema.Array(Schema.NullOr(importSortedRunSchema)),
	phase: Schema.Literals(["collection", "application", "seal"]),
});
export default defineWorkflow({
	slug: definitionSlug,
	checkpoint: checkpointSchema,
	name: "Media integration ingestion",
	integrationProviders: mediaSourceIntegrationProviders,
	input: Schema.Union([
		genericImportWorkflowInputSchema,
		integrationConfirmationWorkflowInputSchema,
	]),
	output: Schema.Union([
		genericImportWorkflowResultSchema,
		integrationConfirmationWorkflowResultSchema,
	]),
	run: (input, step, checkpoint) =>
		Effect.gen(function* () {
			if ("ingestionConfirmation" in input) {
				const slug = input.plan.selection["integration-adapter"];
				if (input.plan.operation !== definitionSlug || typeof slug !== "string") {
					return yield* new MediaWorkflowError({
						message: "Media confirmation plan does not select its admitted adapter",
					});
				}
				const context = yield* Schema.decodeUnknownEffect(
					Schema.Record(Schema.String, Schema.Unknown),
				)(input.integrationContext);
				yield* step.activity(
					`confirm:${input.ingestionConfirmation.batchId}:${input.ingestionConfirmation.part}`,
					selectExecutable(mediaIntegrations, slug),
					{ ...context, ingestionConfirmation: input.ingestionConfirmation },
				);
				return { output: { confirmed: true as const } };
			}
			const saved =
				checkpoint ??
				(yield* Effect.gen(function* () {
					const admitted = yield* step.activity("settings", mediaControl, {
						action: "settings",
						artifactHandle: input.sourcePayloadHandle,
					});
					const integrationScriptSlug = admitted.settings["integrationScriptSlug"];
					if (
						input.plan.operation !== "integration" ||
						typeof integrationScriptSlug !== "string" ||
						input.plan.selection["integration-adapter"] !== integrationScriptSlug
					) {
						return yield* new MediaWorkflowError({
							message: "Media integration plan does not match its admitted collector",
						});
					}
					const initial: typeof checkpointSchema.Type = {
						runs: [],
						run: null,
						issues: [],
						segment: 0,
						ordinal: 64,
						carry: null,
						incomplete: false,
						collectionPage: 0,
						application: null,
						phase: "collection",
						integrationScriptSlug,
						integrationContext: admitted.settings["integrationContext"] ?? {},
					};
					return initial;
				}));
			const state = { ...saved, runs: [...saved.runs], issues: [...saved.issues] };
			const attribution = { runId: input.runId, command: input.command };
			const runs = mediaSortedRuns(step, attribution, state);
			if (state.phase === "collection") {
				const collected = yield* step.child(`collection:${state.segment}`, collection, {
					...attribution,
					carry: state.carry,
					ordinal: state.ordinal,
					page: state.collectionPage,
					integrationContext: state.integrationContext,
					integrationScriptSlug: state.integrationScriptSlug,
				});
				state.ordinal = collected.ordinal;
				state.collectionPage = collected.page;
				state.carry = collected.carry;
				if (collected.sourceFailure) {
					state.incomplete = true;
					appendMediaIssues(
						state.issues,
						[
							{
								severity: "error",
								attribution: null,
								operationId: null,
								recordKind: "source",
								id: `integration-source-failure:${state.segment}`,
								reason: { key: null, code: collected.sourceFailure },
							},
						],
						1000,
					);
				}
				if (collected.run) {
					yield* runs.add(collected.run, `integration-sort-segment-${state.segment}`);
				}
				state.segment++;
				if (collected.done) {
					state.run = yield* runs.finish("source-final");
					state.phase = state.run ? "application" : "seal";
					state.segment = 0;
				}
				return yield* step.save(state);
			}
			if (state.phase === "application" && state.run) {
				const previous = state.application;
				const result = yield* step.child(`application:${state.segment}`, application, {
					...attribution,
					run: state.run,
					ordinal: state.ordinal,
					page: previous?.page ?? 0,
					batch: previous?.batch ?? 0,
					offset: previous?.offset ?? 0,
					itemIndex: previous?.itemIndex ?? 0,
					dedupKey: previous?.dedupKey ?? null,
					issueLimit: 1000 - state.issues.length,
					integrationContext: state.integrationContext,
					integrationScriptSlug: state.integrationScriptSlug,
				});
				state.ordinal = result.ordinal;
				state.incomplete ||= result.incomplete;
				appendMediaIssues(state.issues, result.issues, 1000);
				state.application = { ...result, issues: [] };
				yield* step.child(`progress:${state.segment}`, genericImportActivityReference, {
					...attribution,
					operation: importActivityOperation({
						kind: "writing",
						unit: "batches",
						id: "application",
						completed: result.batch,
						lastAdvancedAt: input.command.occurredAt,
						state: result.done ? "completed" : "running",
					}),
				});
				state.segment++;
				if (result.done) {
					state.phase = "seal";
				}
				return yield* step.save(state);
			}
			const sealed = yield* step.child("seal", genericImportSealReference, {
				...attribution,
				operation: { action: "seal" },
			});
			if (
				authoritativeMediaInventoryAdapters.has(state.integrationScriptSlug) &&
				!state.incomplete
			) {
				const result = yield* step.activity(`inventory-reconcile:${state.segment}`, reconcile, {
					runId: input.runId,
				});
				if (!result.done) {
					return yield* step.save({ ...state, segment: state.segment + 1 });
				}
			}
			return { output: { issues: state.issues, summary: sealed.summary } };
		}),
});
