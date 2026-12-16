import { LifecycleCommand } from "@ryot-io/plugin-backend-sdk/imports";
import { Schema } from "@ryot-io/plugin-kit/effect";

export const MediaImportResolutionActivityInput = Schema.Struct({
	value: Schema.String,
	identifierType: Schema.String,
});

export const MediaImportResolutionActivityResult = Schema.Union([
	Schema.Struct({ status: Schema.Literal("completed"), externalId: Schema.NullOr(Schema.String) }),
	Schema.Struct({ message: Schema.String, status: Schema.Literal("failed") }),
]);

const MediaImportResolutionCandidate = Schema.Struct({
	providerSlug: Schema.String,
	operationSlug: Schema.String,
});

export const MediaImportResolutionWorkflowInput = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({
			index: Schema.Finite,
			value: Schema.String,
			identifierType: Schema.String,
			candidates: Schema.Array(MediaImportResolutionCandidate),
		}),
	),
});

export const MediaImportResolutionWorkflowOutput = Schema.Struct({
	results: Schema.Array(
		Schema.Union([
			Schema.Struct({
				index: Schema.Finite,
				externalId: Schema.String,
				providerSlug: Schema.String,
				status: Schema.Literal("resolved"),
			}),
			Schema.Struct({
				index: Schema.Finite,
				errors: Schema.Array(Schema.String),
				status: Schema.Literal("unresolved"),
			}),
		]),
	),
});

export const MediaImportPopulationWorkflowInput = Schema.Struct({
	items: Schema.Array(
		Schema.Union([
			Schema.Struct({
				index: Schema.Finite,
				command: LifecycleCommand,
				externalId: Schema.String,
				providerId: Schema.String,
				entitySchemaSlug: Schema.String,
				userId: Schema.optional(Schema.String),
			}),
			Schema.Struct({
				index: Schema.Finite,
				command: LifecycleCommand,
				externalId: Schema.String,
				providerSlug: Schema.String,
				entitySchemaSlug: Schema.String,
			}),
		]),
	),
});

export const KernelEntityImportResult = Schema.Union([
	Schema.Struct({
		status: Schema.Literal("completed"),
		entity: Schema.Struct({ id: Schema.String }),
	}),
	Schema.Struct({
		message: Schema.String,
		status: Schema.Literal("failed"),
		stage: Schema.Literal("population"),
	}),
]);

export const MediaImportPopulationWorkflowOutput = Schema.Struct({
	results: Schema.Array(
		Schema.Union([
			Schema.Struct({
				index: Schema.Finite,
				entityId: Schema.String,
				status: Schema.Literal("completed"),
			}),
			Schema.Struct({
				index: Schema.Finite,
				message: Schema.String,
				status: Schema.Literal("failed"),
				stage: Schema.Literal("population"),
			}),
		]),
	),
});

export const MediaRefreshTarget = Schema.Struct({
	entityId: Schema.String,
	externalId: Schema.String,
	providerId: Schema.String,
	entitySchemaSlug: Schema.String,
});

/** Which titles a sweep refreshes: monitored ones, or finished ones whose details were never fetched in full. */
export const MediaRefreshTargets = Schema.Literals(["monitored", "finished"]);

export const MediaRefreshTargetsInput = Schema.Struct({
	targets: MediaRefreshTargets,
	after: Schema.optional(Schema.String),
	limit: Schema.Number.pipe(
		Schema.check(Schema.isInt()),
		Schema.check(Schema.isGreaterThan(0)),
		Schema.check(Schema.isLessThanOrEqualTo(100)),
	),
});

export const MediaRefreshTargetsOutput = Schema.Struct({
	items: Schema.Array(MediaRefreshTarget),
	nextCursor: Schema.NullOr(Schema.String),
});

export const MediaRefreshSweepInput = Schema.Struct({});

export const MediaRefreshSweepOutput = Schema.Struct({
	batchCount: Schema.Number.pipe(
		Schema.check(Schema.isInt()),
		Schema.check(Schema.isGreaterThanOrEqualTo(0)),
	),
	targetCount: Schema.Number.pipe(
		Schema.check(Schema.isInt()),
		Schema.check(Schema.isGreaterThanOrEqualTo(0)),
	),
});

export const MediaTrendingProviderOutput = Schema.Union([
	Schema.Struct({ itemCount: Schema.Finite, status: Schema.Literal("fetched") }),
	Schema.Struct({ status: Schema.Literal("failed") }),
]);

export const MediaTrendingWorkflowOutput = Schema.Struct({
	synced: Schema.Boolean,
	itemCount: Schema.Finite,
	providerCount: Schema.Finite,
});
