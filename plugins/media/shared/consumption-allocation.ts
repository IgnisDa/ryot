import { Schema } from "@ryot-app/plugin-kit/effect";
import { CalendarDate } from "@ryot-app/plugin-kit/schema";

import { ConsumptionBasis, MediaPosition, MediaPositionUnit, SourceProgress } from "./consumption";

const Nonnegative = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const ConsumptionObservation = Schema.Struct({
	id: Schema.String,
	entityId: Schema.String,
	occurredAt: Schema.String,
	closesRun: Schema.Boolean,
	entitySchemaSlug: Schema.String,
	eventSchemaSlug: Schema.Literals(["progress", "complete", "item-complete", "dropped", "on_hold"]),
	automatic: Schema.optionalKey(
		Schema.Struct({
			sourceEventId: Schema.String,
			rule: Schema.Literals(["progress", "coverage"]),
		}),
	),
	properties: Schema.Struct({
		consumptionBasis: ConsumptionBasis,
		timeSpent: Schema.optionalKey(Nonnegative),
		platform: Schema.optionalKey(Schema.String),
		position: Schema.optionalKey(MediaPosition),
		sourceRun: Schema.optionalKey(Schema.String),
		progressPages: Schema.optionalKey(Nonnegative),
		calendarDate: Schema.optionalKey(CalendarDate),
		dateUnknown: Schema.optionalKey(Schema.Boolean),
		sourceProgress: Schema.optionalKey(SourceProgress),
		progressPercent: Schema.optionalKey(Nonnegative.check(Schema.isLessThanOrEqualTo(100))),
	}),
});
export type ConsumptionObservation = typeof ConsumptionObservation.Type;

export const consumptionMeasureUnits = [
	"minutes",
	"pages",
	"episodes",
	"chapters",
	"volumes",
] as const;
export const ConsumptionMeasureUnit = Schema.Literals(consumptionMeasureUnits);
export type ConsumptionMeasureUnit = typeof ConsumptionMeasureUnit.Type;

const RecordedAnchor = Schema.Struct({
	amount: Nonnegative,
	index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1)),
});
const UnitAnchors = Schema.Struct({
	pages: RecordedAnchor,
	minutes: RecordedAnchor,
	volumes: RecordedAnchor,
	episodes: RecordedAnchor,
	chapters: RecordedAnchor,
});

export const ConsumptionRunPlan = Schema.Struct({
	count: Schema.Int,
	anchors: UnitAnchors,
	positionBasis: Schema.NullOr(ConsumptionBasis),
});
export type ConsumptionRunPlan = typeof ConsumptionRunPlan.Type;

const UnitAllocation = Schema.Struct({ recorded: Nonnegative, fraction: Nonnegative });
export const ConsumptionAllocationState = Schema.Struct({
	index: Schema.Int,
	units: Schema.Struct({
		pages: UnitAllocation,
		minutes: UnitAllocation,
		volumes: UnitAllocation,
		episodes: UnitAllocation,
		chapters: UnitAllocation,
	}),
});
export type ConsumptionAllocationState = typeof ConsumptionAllocationState.Type;

const ConsumptionAttribution = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("unknown") }),
	Schema.Struct({ value: CalendarDate, kind: Schema.Literal("date") }),
	Schema.Struct({ value: Schema.String, kind: Schema.Literal("instant") }),
]);

export const ConsumptionAllocation = Schema.Struct({
	eventId: Schema.String,
	titleCompletions: Schema.Int,
	episodeCompletions: Schema.Int,
	activeObservation: Schema.Boolean,
	attribution: ConsumptionAttribution,
	quantities: Schema.Array(
		Schema.Struct({
			recorded: Nonnegative,
			estimated: Nonnegative,
			missing: Schema.Boolean,
			unit: ConsumptionMeasureUnit,
			supersededEstimate: Schema.Boolean,
		}),
	).check(Schema.isMaxLength(5)),
});
export type ConsumptionAllocation = typeof ConsumptionAllocation.Type;

export const emptyConsumptionRunPlan = (): ConsumptionRunPlan => ({
	count: 0,
	positionBasis: null,
	anchors: {
		pages: { amount: 0, index: -1 },
		minutes: { amount: 0, index: -1 },
		volumes: { amount: 0, index: -1 },
		episodes: { amount: 0, index: -1 },
		chapters: { amount: 0, index: -1 },
	},
});

export const emptyConsumptionAllocationState = (): ConsumptionAllocationState => ({
	index: 0,
	units: {
		pages: { recorded: 0, fraction: 0 },
		minutes: { recorded: 0, fraction: 0 },
		volumes: { recorded: 0, fraction: 0 },
		episodes: { recorded: 0, fraction: 0 },
		chapters: { recorded: 0, fraction: 0 },
	},
});

const isParent = (observation: ConsumptionObservation) =>
	observation.entitySchemaSlug === "show" || observation.entitySchemaSlug === "podcast";

const cumulativePosition = (observation: ConsumptionObservation) =>
	observation.eventSchemaSlug === "item-complete" ? undefined : observation.properties.position;

const recordedAmount = (observation: ConsumptionObservation, unit: ConsumptionMeasureUnit) => {
	if (observation.automatic !== undefined || isParent(observation)) {
		return undefined;
	}
	if (unit === "minutes") {
		return observation.properties.timeSpent;
	}
	if (unit === "pages") {
		return observation.properties.progressPages;
	}
	const position = cumulativePosition(observation);
	return position?.unit === unit ? position.position : undefined;
};

export const planConsumptionObservation = (
	plan: ConsumptionRunPlan,
	observation: ConsumptionObservation,
): ConsumptionRunPlan => {
	const anchors = { ...plan.anchors };
	for (const unit of consumptionMeasureUnits) {
		const amount = recordedAmount(observation, unit);
		if (amount !== undefined && amount >= anchors[unit].amount) {
			anchors[unit] = { amount, index: plan.count };
		}
	}
	return {
		anchors,
		count: plan.count + 1,
		positionBasis:
			plan.positionBasis ??
			(cumulativePosition(observation) === undefined
				? null
				: observation.properties.consumptionBasis),
	};
};

/** Observations without a position, such as a closing completion, follow the run's position unit. */
const runBasis = (plan: ConsumptionRunPlan, observation: ConsumptionObservation) =>
	cumulativePosition(observation) === undefined &&
	plan.positionBasis !== null &&
	plan.positionBasis.unit !== observation.properties.consumptionBasis.unit
		? plan.positionBasis
		: observation.properties.consumptionBasis;

const observationFraction = (
	observation: ConsumptionObservation,
	basis: ConsumptionBasis,
	unit: ConsumptionMeasureUnit,
) => {
	if (observation.automatic !== undefined || unit !== basis.unit) {
		return undefined;
	}
	if (observation.eventSchemaSlug === "complete") {
		return 1;
	}
	if (observation.properties.progressPercent !== undefined) {
		return observation.properties.progressPercent / 100;
	}
	if (unit === "minutes") {
		return undefined;
	}
	const amount = recordedAmount(observation, unit);
	const total = basis.total;
	return amount === undefined || total === undefined || total === 0 ? undefined : amount / total;
};

const attribution = (observation: ConsumptionObservation): ConsumptionAllocation["attribution"] => {
	if (observation.properties.dateUnknown === true) {
		return { kind: "unknown" };
	}
	if (observation.properties.calendarDate !== undefined) {
		return { kind: "date", value: observation.properties.calendarDate };
	}
	return { kind: "instant", value: observation.occurredAt };
};

export const allocateConsumptionObservation = (
	plan: ConsumptionRunPlan,
	state: ConsumptionAllocationState,
	observation: ConsumptionObservation,
): { readonly state: ConsumptionAllocationState; readonly allocation: ConsumptionAllocation } => {
	const quantities: ConsumptionAllocation["quantities"][number][] = [];
	const units = { ...state.units };
	const item =
		observation.eventSchemaSlug === "item-complete" ? observation.properties.position : undefined;
	if (observation.eventSchemaSlug === "item-complete" && item === undefined) {
		throw new Error("Item occurrence is missing its identity");
	}
	let activeObservation = item !== undefined;
	const basis = runBasis(plan, observation);
	if (!isParent(observation) && observation.automatic === undefined) {
		for (const unit of consumptionMeasureUnits) {
			const primary = unit === basis.unit;
			if (item !== undefined && unit !== "minutes") {
				continue;
			}
			const anchor = plan.anchors[unit];
			if (!primary && anchor.index < 0) {
				continue;
			}
			const previous = state.units[unit];
			const amount = recordedAmount(observation, unit);
			const fraction = observationFraction(observation, basis, unit);
			const recorded = amount === undefined ? 0 : Math.max(0, amount - previous.recorded);
			const measured = amount !== undefined;
			if (!measured && fraction === undefined) {
				continue;
			}
			const nextFraction =
				measured && unit !== "minutes" && recorded === 0
					? previous.fraction
					: Math.max(previous.fraction, fraction ?? 0);
			const increased = nextFraction > previous.fraction;
			const supersededEstimate = !measured && primary && increased && state.index <= anchor.index;
			let estimated = 0;
			let missing = false;
			if (!measured && primary && increased && !supersededEstimate) {
				const total = basis.total;
				if ((unit === "minutes" && anchor.index >= 0) || total === undefined) {
					missing = true;
				} else {
					estimated = Math.max(
						0,
						nextFraction * total - Math.max(previous.fraction * total, previous.recorded),
					);
				}
			}
			activeObservation ||= recorded > 0 || increased;
			units[unit] = { fraction: nextFraction, recorded: Math.max(previous.recorded, amount ?? 0) };
			quantities.push({ unit, missing, recorded, estimated, supersededEstimate });
		}
	}
	if (item !== undefined) {
		quantities.push({
			recorded: 1,
			estimated: 0,
			missing: false,
			unit: item.unit,
			supersededEstimate: false,
		});
	}
	const complete = observation.eventSchemaSlug === "complete";
	const episode =
		observation.entitySchemaSlug === "show-episode" ||
		observation.entitySchemaSlug === "podcast-episode";
	return {
		state: { units, index: state.index + 1 },
		allocation: {
			quantities,
			activeObservation,
			eventId: observation.id,
			attribution: attribution(observation),
			titleCompletions: complete && !episode ? 1 : 0,
			episodeCompletions: complete && episode ? 1 : 0,
		},
	};
};

const OpenConsumptionRun = Schema.Struct({
	runKey: Schema.String,
	unit: Schema.NullOr(MediaPositionUnit),
	platform: Schema.NullOr(Schema.String),
});
type OpenConsumptionRun = typeof OpenConsumptionRun.Type;

export const ConsumptionRunCursor = Schema.Struct({
	/** Runs no completion has closed yet, the most recently observed first. */
	open: Schema.Array(OpenConsumptionRun),
	closed: Schema.NullOr(Schema.Struct({ runKey: Schema.String, closedBy: Schema.String })),
});
export type ConsumptionRunCursor = typeof ConsumptionRunCursor.Type;

export const emptyConsumptionRunCursor = (): ConsumptionRunCursor => ({ open: [], closed: null });

/**
 * An observation on a platform continues that platform's run, else adopts the latest run without a
 * platform; one without a platform continues the latest run.
 */
const latestOpenRun = (open: ReadonlyArray<OpenConsumptionRun>, platform: null | string) =>
	platform === null
		? open[0]
		: (open.find((run) => run.platform === platform) ?? open.find((run) => run.platform === null));

export const consumptionRunForObservation = (
	cursor: ConsumptionRunCursor,
	observation: ConsumptionObservation,
): { readonly runKey: string; readonly cursor: ConsumptionRunCursor } => {
	if (observation.properties.sourceRun !== undefined) {
		return {
			cursor,
			runKey: JSON.stringify([observation.entityId, "source", observation.properties.sourceRun]),
		};
	}
	if (observation.eventSchemaSlug === "item-complete") {
		return { cursor, runKey: JSON.stringify([observation.entityId, "item", observation.id]) };
	}
	if (observation.automatic?.rule === "progress") {
		if (cursor.closed?.closedBy !== observation.automatic.sourceEventId) {
			throw new Error("Automatic completion has no matching retained run boundary");
		}
		return { cursor, runKey: cursor.closed.runKey };
	}
	const unit = cumulativePosition(observation)?.unit ?? null;
	const platform = observation.properties.platform ?? null;
	const latest = latestOpenRun(cursor.open, platform);
	const run =
		unit !== null && typeof latest?.unit === "string" && latest.unit !== unit ? undefined : latest;
	const runKey = run?.runKey ?? JSON.stringify([observation.entityId, "event", observation.id]);
	const closes = observation.closesRun || observation.eventSchemaSlug === "complete";
	const others = cursor.open.filter((candidate) => candidate !== latest);
	return {
		runKey,
		cursor: {
			closed: closes ? { runKey, closedBy: observation.id } : cursor.closed,
			open: closes
				? others
				: [
						{
							runKey,
							unit: unit ?? run?.unit ?? null,
							platform: platform ?? run?.platform ?? null,
						},
						...others,
					],
		},
	};
};
