import { type FoldResult, foldRollupRow } from "@ryot-io/plugin-backend-sdk/folds";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { compareCodeUnits, EventId } from "@ryot-io/plugin-kit/schema";

import {
	allocateConsumptionObservation,
	type ConsumptionAllocationState,
	ConsumptionObservation,
	type ConsumptionRunCursor,
	consumptionRunForObservation,
	emptyConsumptionAllocationState,
	emptyConsumptionRunCursor,
	emptyConsumptionRunPlan,
	planConsumptionObservation,
} from "../../shared/consumption-allocation";
import {
	ConsumptionContribution,
	consumptionContribution,
} from "../../shared/consumption-projection";
import { consumptionRollup, consumptionRollupRow } from "../../shared/consumption-rollup";
import { MediaSandboxError } from "../lib/failures";
import { type FoldEvent, isConsumption, type ProgressCompletion, sourceRunOf } from "./events";
import { compareHistory } from "./history";

const groupOf = (event: FoldEvent) => {
	const run = sourceRunOf(event);
	if (run !== null) {
		return `source:${run}`;
	}
	return event.eventSchemaSlug === "item-complete" ? `item:${event.id}` : "";
};

const allocationFailure = (cause: unknown) =>
	new MediaSandboxError({ message: cause instanceof Error ? cause.message : String(cause) });

/**
 * Allocates each consumption event's contribution, title by title, in source-run groups and then
 * history order. Retained boundaries close their progress runs, and automatic completions join them.
 * A run holding a `context` event is only partly known, so it contributes nothing. A progress event's
 * projection also records the completion the fold wrote from it, and each contribution carries its
 * `consumption` rollup row.
 */
export const consumptionContributions = Effect.fn("consumptionContributions")(function* (input: {
	readonly context?: ReadonlySet<string>;
	readonly boundaries: ReadonlySet<string>;
	readonly history: ReadonlyArray<FoldEvent>;
	readonly records: ReadonlyMap<string, ProgressCompletion>;
	readonly automatic: ReadonlyMap<
		string,
		{ readonly sourceEventId: string; readonly rule: "progress" | "coverage" }
	>;
}) {
	const byEntity = new Map<string, Array<{ group: string; event: FoldEvent }>>();
	for (const event of input.history) {
		if (!isConsumption(event)) {
			continue;
		}
		const rows = byEntity.get(event.entityId) ?? [];
		rows.push({ event, group: groupOf(event) });
		byEntity.set(event.entityId, rows);
	}
	const contributions: Array<
		FoldResult["events"][number] & { readonly rollups: NonNullable<FoldResult["rollups"]>[string] }
	> = [];
	for (const rows of byEntity.values()) {
		rows.sort(
			(left, right) =>
				compareCodeUnits(left.group, right.group) || compareHistory(left.event, right.event),
		);
		const runs = new Map<
			string,
			{ events: Array<FoldEvent>; observations: Array<ConsumptionObservation> }
		>();
		let cursor: ConsumptionRunCursor = emptyConsumptionRunCursor();
		for (const { event } of rows) {
			const automatic = input.automatic.get(event.id);
			const observation = yield* Schema.decodeUnknownEffect(ConsumptionObservation)({
				id: event.id,
				entityId: event.entityId,
				occurredAt: event.occurredAt,
				properties: event.properties,
				eventSchemaSlug: event.eventSchemaSlug,
				entitySchemaSlug: event.entitySchemaSlug,
				closesRun: input.boundaries.has(event.id),
				...(automatic === undefined ? {} : { automatic }),
			});
			const next = yield* Effect.try({
				catch: allocationFailure,
				try: () => consumptionRunForObservation(cursor, observation),
			});
			cursor = next.cursor;
			const run = runs.get(next.runKey);
			if (run === undefined) {
				runs.set(next.runKey, { events: [event], observations: [observation] });
			} else {
				run.observations.push(observation);
				run.events.push(event);
			}
		}
		for (const run of runs.values()) {
			if (run.events.some(({ id }) => input.context?.has(id) === true)) {
				continue;
			}
			const plan = run.observations.reduce(planConsumptionObservation, emptyConsumptionRunPlan());
			let state: ConsumptionAllocationState = emptyConsumptionAllocationState();
			for (const observation of run.observations) {
				const next = yield* Effect.try({
					catch: allocationFailure,
					try: () => allocateConsumptionObservation(plan, state, observation),
				});
				state = next.state;
				const completion = input.records.get(observation.id);
				const contribution = consumptionContribution(next.allocation);
				contributions.push({
					eventId: EventId.make(observation.id),
					rollups: foldRollupRow(
						consumptionRollup,
						consumptionRollupRow(contribution, observation),
					),
					properties: {
						contribution: yield* Schema.encodeEffect(Schema.toCodecJson(ConsumptionContribution))(
							contribution,
						),
						...(completion === undefined ? {} : { completion }),
					},
				});
			}
		}
	}
	return contributions;
});
