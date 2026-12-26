import { BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";

import { IngestionPayloads } from "#modules/assets/storage/ingestion-payloads";
import { IngestionCaptures } from "#modules/imports/capture-service";
import { IngestionExecution } from "#modules/imports/execution-service";
import { ImportsRepository } from "#modules/imports/repository";
import { ImportWorkflowPinning } from "#modules/imports/workflow-pinning";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import { makeAppConfigLayer } from "#testing/effect";
import { uncountedUsageLayer } from "#testing/usage";

export const ingestionRetirementTestLayer = Layer.effect(
	IngestionExecution,
	IngestionExecution.make,
).pipe(
	Layer.provide(
		Layer.effect(IngestionCaptures, IngestionCaptures.make).pipe(
			Layer.provide(Layer.effect(IngestionPayloads, IngestionPayloads.make)),
			Layer.provide(ImportsRepository.layer),
			Layer.provide(WorkflowExecutionNotifications.layer),
		),
	),
	Layer.provide(ImportsRepository.layer),
	Layer.provide(
		Layer.effect(
			ImportWorkflowPinning,
			Effect.map(SandboxWorkflowReferenceRepository, (references) => ({
				release: references.release,
				preRegister: () => Effect.die("Unexpected plugin admission during user retirement"),
			})),
		).pipe(Layer.provide(SandboxWorkflowReferenceRepository.layer)),
	),
	Layer.provide(
		Layer.mergeAll(
			BunServices.layer,
			makeAppConfigLayer(),
			WorkflowExecutionNotifications.layer,
			uncountedUsageLayer,
		),
	),
);
