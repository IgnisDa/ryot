import {
	type AutomationPolicyInput,
	decideEachPolicyItem,
	defineAutomationPolicy,
	setDraftProperties,
} from "@ryot-io/plugin-backend-sdk/automation";
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { DateTime, Effect, Option, Result, Schema } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	parameters,
	schemaOwnerPredicate,
	selectedField,
	selectedOptionalRow,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { calendarDaysBetween, jsonValueEquals, type TimeZone } from "@ryot-io/plugin-kit/schema";

import { dayInstant, finishInstant } from "../../shared/activity-day";
import {
	CALENDAR_DATE_TOLERANCE_DAYS,
	ConsumptionBasis,
	consumptionBasisFor,
	hasStrayVolume,
	MediaPosition,
	progressReachesTotal,
	SourceProgress,
} from "../../shared/consumption";
import { canonicalGamePlatform } from "../../shared/game-platforms";
import { consumptionBasisRule } from "../../shared/media-activity-profiles";
import { catalogMessage } from "../../shared/messages.generated";
import { consumedEntitySchemaSlugs, eventTarget } from "./triggers";

const targetRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				validation: { required: true },
				description: "entityId to read",
				label: catalogMessage("query-parameter.entity"),
			},
			schemaSlug: {
				type: "string",
				validation: { required: true },
				description: "schemaSlug to read",
				label: catalogMessage("query-parameter.media-type"),
			},
		},
	});
	const entity = table("entity", "consumptionTarget");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ target }) => Result.succeed(target),
		queries: {
			target: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				selection: {
					properties: selectedField(
						column(entity, "properties"),
						Schema.Record(Schema.String, Schema.Json),
					),
				},
				where: and(
					eq(column(entity, "id"), inputParameters.value("entityId")),
					and(
						schemaOwnerPredicate(entity, "entitySchemaPluginId", { kind: "self" }),
						eq(column(entity, "entitySchemaSlug"), inputParameters.value("schemaSlug")),
					),
				),
			}),
		},
	});
})();
type EventDraft = Extract<
	AutomationPolicyInput["automation"]["payload"],
	{ readonly resource: "event"; readonly operation: "create" }
>["draft"];

const reject = (reason: LocalMessage) => ({ reason, action: "reject" }) as const;

const decideBasis = Effect.fn("retainConsumptionFacts")(function* (
	payload: AutomationPolicyInput["automation"]["payload"],
	host: Pick<ScriptHost, "executeRyotql">,
) {
	if (payload.resource !== "event" || payload.operation === "delete") {
		return { action: "allow" } as const;
	}
	const { draft } = payload;
	const properties = draft.properties;
	const position = Schema.decodeUnknownOption(MediaPosition)(properties["position"]);
	const sourceProgress = Schema.decodeUnknownOption(SourceProgress)(properties["sourceProgress"]);
	if (
		(position._tag === "Some" && hasStrayVolume(position.value)) ||
		(sourceProgress._tag === "Some" && hasStrayVolume(sourceProgress.value))
	) {
		return reject(catalogMessage("rejection.position.volume-without-chapter"));
	}
	if (
		payload.operation === "update" &&
		!jsonValueEquals(payload.before.properties["sourceProgress"], properties["sourceProgress"])
	) {
		return reject(catalogMessage("rejection.consumption.source-progress-immutable"));
	}
	if (
		payload.operation === "update" &&
		!jsonValueEquals(payload.before.properties["sourceRun"], properties["sourceRun"])
	) {
		return reject(catalogMessage("rejection.consumption.source-run-immutable"));
	}
	const calendarDate = properties["calendarDate"];
	if (calendarDate !== undefined && properties["dateUnknown"] === true) {
		return reject(catalogMessage("rejection.consumption.date-unknown-conflict"));
	}
	if (
		typeof calendarDate === "string" &&
		Math.abs(
			calendarDaysBetween(
				DateTime.formatIsoDate(DateTime.makeUnsafe(draft.occurredAt)),
				calendarDate,
			),
		) > CALENDAR_DATE_TOLERANCE_DAYS
	) {
		return reject(catalogMessage("rejection.consumption.date-out-of-range"));
	}
	const item = draft.eventSchemaSlug === "item-complete";
	const progress = ["progressPercent", ...(item ? [] : ["position"])].filter(
		(key) => properties[key] !== undefined,
	);
	if (progress.length > 1) {
		return reject(catalogMessage("rejection.consumption.multiple-progress"));
	}
	if (item && progress.length > 0) {
		return reject(catalogMessage("rejection.consumption.item-progress"));
	}
	const runUnit = item || position._tag === "None" ? undefined : position.value.unit;
	const retained =
		payload.operation === "update" ? payload.before.properties["consumptionBasis"] : undefined;
	if (payload.operation === "update" && retained === undefined) {
		return reject(catalogMessage("rejection.consumption.basis-missing"));
	}
	const retainedUnit = Schema.decodeUnknownOption(ConsumptionBasis)(retained);
	const unitChanged =
		runUnit !== undefined &&
		retainedUnit._tag === "Some" &&
		retainedUnit.value.unit !== consumptionBasisRule(draft.entitySchemaSlug, runUnit).unit;
	if (retained !== undefined && !unitChanged) {
		if (!jsonValueEquals(retained, properties["consumptionBasis"])) {
			return setDraftProperties("event", { consumptionBasis: retained });
		}
		return { action: "allow" } as const;
	}
	if (properties["consumptionBasis"] !== undefined && !unitChanged) {
		const basis = Schema.decodeUnknownOption(ConsumptionBasis)(properties["consumptionBasis"]);
		const expected =
			runUnit === undefined
				? [
						consumptionBasisRule(draft.entitySchemaSlug),
						consumptionBasisRule(draft.entitySchemaSlug, "volumes"),
					]
				: [consumptionBasisRule(draft.entitySchemaSlug, runUnit)];
		if (
			basis._tag === "None" ||
			!expected.some(
				(rule) =>
					basis.value.unit === rule.unit &&
					basis.value.property === rule.property &&
					(rule.property !== undefined || basis.value.total === undefined),
			)
		) {
			return reject(catalogMessage("rejection.consumption.basis-invalid"));
		}
		return { action: "allow" } as const;
	}
	if (properties["completionKey"] !== undefined) {
		return reject(catalogMessage("rejection.consumption.basis-required-for-completion"));
	}
	if (properties["sourceRun"] !== undefined && !unitChanged) {
		return reject(catalogMessage("rejection.consumption.basis-required-for-import"));
	}
	const target = yield* executeRyotqlRecipe(host.executeRyotql, targetRecipe, {
		entityId: draft.entityId,
		schemaSlug: draft.entitySchemaSlug,
	});
	if (target === undefined) {
		return reject(catalogMessage("rejection.activity.entity-not-found"));
	}
	return setDraftProperties("event", {
		consumptionBasis: consumptionBasisFor(draft.entitySchemaSlug, target.properties, runUnit),
	});
});

/**
 * The end of its day for a finish known only by its day, which is written at that day's UTC midnight.
 * Any other instant was chosen by whoever wrote it and stays.
 */
const finishOfDay = Effect.fn("finishOfDay")(function* (
	draft: EventDraft,
	properties: EventDraft["properties"],
	latest: string,
	timeZone: Effect.Effect<TimeZone, unknown>,
) {
	const day = properties["calendarDate"];
	if (typeof day !== "string" || Date.parse(draft.occurredAt) !== Date.parse(dayInstant(day))) {
		return undefined;
	}
	const basis = Schema.decodeUnknownOption(ConsumptionBasis)(properties["consumptionBasis"]);
	const finishes =
		draft.eventSchemaSlug === "complete" ||
		draft.eventSchemaSlug === "item-complete" ||
		(draft.eventSchemaSlug === "progress" &&
			progressReachesTotal(properties, Option.getOrUndefined(basis)));
	return finishes ? finishInstant(day, yield* timeZone, latest) : undefined;
});

/** Adds the catalog spelling of a platform and the time of a day-only finish to the basis decision. */
const decide = Effect.fn("canonicalConsumptionFacts")(function* (
	{ payload, occurredAt: latest }: AutomationPolicyInput["automation"],
	host: Pick<ScriptHost, "executeRyotql">,
	timeZone: Effect.Effect<TimeZone, unknown>,
) {
	const decision = yield* decideBasis(payload, host);
	if (
		payload.resource !== "event" ||
		payload.operation === "delete" ||
		decision.action === "reject"
	) {
		return decision;
	}
	const { draft } = payload;
	const { platform } = draft.properties;
	const canonical = typeof platform === "string" ? canonicalGamePlatform(platform) : null;
	const set = {
		...(decision.action === "transform" ? decision.patch.draft.properties.set : {}),
		...(canonical === null || canonical === platform ? {} : { platform: canonical }),
	};
	const occurredAt = yield* finishOfDay(draft, { ...draft.properties, ...set }, latest, timeZone);
	const changesProperties = Object.keys(set).length > 0;
	if (!changesProperties && occurredAt === undefined) {
		return { action: "allow" } as const;
	}
	return {
		action: "transform",
		patch: {
			resource: "event",
			draft: {
				...(occurredAt === undefined ? {} : { occurredAt }),
				...(changesProperties ? { properties: { set, remove: [] } } : {}),
			},
		},
	} as const;
});

export default defineAutomationPolicy({
	slug: "media.consumption",
	name: "Retain consumption basis",
	run: (input, host) =>
		Effect.gen(function* () {
			const timeZone = yield* Effect.cached(
				host.getUserPreferences().pipe(Effect.map((preferences) => preferences.timeZone)),
			);
			return yield* decideEachPolicyItem(input, ({ automation }) =>
				decide(automation, host, timeZone),
			);
		}),
	trigger: {
		position: 200,
		inputProjection: {
			event: {
				properties: [
					"consumptionBasis",
					"calendarDate",
					"dateUnknown",
					"progressPercent",
					"position",
					"timeSpent",
					"completionKey",
					"sourceRun",
					"sourceProgress",
					"platform",
				],
			},
		},
		targets: consumedEntitySchemaSlugs.flatMap((entity) => {
			const events =
				entity === "show" || entity === "podcast" ? ["complete"] : ["progress", "complete"];
			if (!entity.endsWith("-episode")) {
				events.push("dropped", "on_hold");
			}
			if (entity === "anime" || entity === "manga") {
				events.push("item-complete");
			}
			return events.flatMap((event) =>
				(["create", "update"] as const).map((operation) =>
					Object.assign({}, eventTarget(`${entity}:${event}`), { operation }),
				),
			);
		}),
	},
});
