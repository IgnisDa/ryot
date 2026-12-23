import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { DateTime, Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { eventReadRecipe } from "@ryot-io/plugin-kit/ryotql";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";

import { ConsumptionBasis, progressReachesTotal } from "../../shared/consumption";
import { isPositional } from "../../shared/media-activity-profiles";
import { MediaSandboxError } from "../lib/failures";
import { eventTimestamp, jsonObject } from "../lib/records";
import type { MediaProgressEvent } from "../lib/ryotql";
import type { MediaImportWriteChunkInput } from "./schemas";

const PROGRESS_INTERVAL_SECONDS = 30;

type Properties = Readonly<Record<string, JsonValue>>;
type ProgressEvent = Pick<MediaProgressEvent, "createdAt" | "properties" | "occurredAt">;
type Host = Pick<ScriptHost, "log" | "executeRyotql" | "getPluginConfig" | "getCurrentIntegration">;
const encodeProgressIdentity = (identity: ReadonlyArray<string>) =>
	Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)))(identity).pipe(
		Effect.orDie,
	);

const parseProgressPercent = (value: JsonValue | undefined) => {
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : null;
	}
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
};

const toFiniteNumber = (value: unknown) => {
	const parsed = typeof value === "string" ? Number(value) : value;
	return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
};

/** A comparable key for a positional observation, so equal numbers in different units differ. */
const progressPosition = (entitySchemaSlug: string, properties: Properties) => {
	const position = properties["position"];
	const value =
		isPositional(entitySchemaSlug) && position !== undefined ? jsonObject(position) : null;
	const number = value === null ? null : parseProgressPercent(value["position"]);
	const unit = value?.["unit"];
	return typeof unit !== "string" || number === null ? null : `${unit}:${number}`;
};

const consumedOnValue = (properties: Properties) => {
	const value = properties["consumedOn"];
	return Array.isArray(value) ? value.filter((item) => typeof item === "string").join(", ") : "";
};

const sortLatestFirst = (left: ProgressEvent, right: ProgressEvent) =>
	eventTimestamp(right.occurredAt) - eventTimestamp(left.occurredAt) ||
	eventTimestamp(right.createdAt) - eventTimestamp(left.createdAt);

export const admitIntegrationProgress = (input: MediaImportWriteChunkInput, host: Host) =>
	Effect.gen(function* () {
		const attribution = input.integration;
		if (!attribution) {
			return input;
		}
		const populationByIndex = new Map(
			input.populationResults.map((result) => [result.index, result]),
		);
		const pending = new Map<string, ProgressEvent[]>();
		const entityGroups: MediaImportWriteChunkInput["entityGroups"][number][] = [];
		for (const [groupIndex, group] of input.entityGroups.entries()) {
			const population = populationByIndex.get(groupIndex);
			if (population?.status !== "completed") {
				entityGroups.push(group);
				continue;
			}
			const events: (typeof group.events)[number][] = [];
			for (const [eventIndex, event] of group.events.entries()) {
				if (event.eventSchemaSlug !== "progress") {
					events.push(event);
					continue;
				}
				const entityId = event.subjectEntityId ?? population.entityId;
				if (event.subjectEntityId && !event.subjectEntitySchemaSlug) {
					return yield* new MediaSandboxError({
						message: "Integration progress subject is missing its resolved schema",
					});
				}
				const entitySchemaSlug = event.subjectEntitySchemaSlug ?? group.entityRef.entitySchemaSlug;
				const identity = [
					entityId,
					entitySchemaSlug,
					event.eventSchemaSlug,
					consumedOnValue(event.properties),
				];
				const fingerprint = yield* encodeProgressIdentity(identity);
				const claimKey = yield* encodeProgressIdentity([
					"media.integration-progress.v1",
					attribution.integrationId,
					...identity,
				]);
				const decideProgress = Effect.fnUntraced(function* () {
					const parsed = parseProgressPercent(event.properties["progressPercent"]);
					const position = progressPosition(entitySchemaSlug, event.properties);
					if (parsed === null && position === null) {
						return { reason: "invalid_progress" };
					}
					const integration = yield* host.getCurrentIntegration();
					const minimum = toFiniteNumber(integration.minimumProgress) ?? 0;
					const maximum = toFiniteNumber(integration.maximumProgress) ?? 100;
					if (parsed !== null && parsed < minimum) {
						return { reason: "below_minimum_progress" };
					}
					const progressPercent = parsed !== null && parsed > maximum ? 100 : parsed;
					const admitted =
						parsed !== null && parsed > maximum
							? { ...event, properties: { ...event.properties, progressPercent: 100 } }
							: event;
					const basis = admitted.properties["consumptionBasis"];
					const completion =
						progressPercent === 100 ||
						progressReachesTotal(
							admitted.properties,
							Schema.is(ConsumptionBasis)(basis) ? basis : undefined,
						);
					if (event.continuousProgress && !completion) {
						return {
							reason: "sample",
							event: {
								...admitted,
								coalescing: {
									kind: "sample" as const,
									intervalSeconds: PROGRESS_INTERVAL_SECONDS,
									fingerprint: yield* encodeProgressIdentity([
										String(position ?? progressPercent),
										consumedOnValue(event.properties),
									]),
								},
							},
						};
					}
					const { items } = yield* executeRyotqlRecipe(
						host.executeRyotql,
						eventReadRecipe({
							owner: { kind: "self" },
							eventSchemaSlug: "progress",
							entitySchemaSlug: entitySchemaSlug,
						}),
						{ entityId: entityId },
						{ pages: { events: { after: undefined, limit: undefined } } },
					);
					const matchingEvents = [
						...items.filter((item) => {
							const properties = jsonObject(item.properties);
							return (
								properties !== null &&
								consumedOnValue(properties) === consumedOnValue(event.properties)
							);
						}),
						...(pending.get(fingerprint) ?? []),
					].sort(sortLatestFirst);
					const comparable = (item: ProgressEvent) => {
						const properties = jsonObject(item.properties);
						if (properties === null) {
							return null;
						}
						return position === null
							? parseProgressPercent(properties["progressPercent"])
							: progressPosition(entitySchemaSlug, properties);
					};
					const since = event.progressSince;
					const latestComparable = matchingEvents
						.filter(
							({ occurredAt }) =>
								since === undefined || eventTimestamp(occurredAt) >= eventTimestamp(since),
						)
						.map(comparable)
						.find((value) => value !== null);
					if (latestComparable === (position ?? progressPercent)) {
						return { reason: "duplicate_progress" };
					}
					const now = yield* DateTime.nowAsDate;
					if (completion) {
						const config = yield* host.getPluginConfig({
							optional: ["progressUpdateThresholdHours"],
						});
						const hours = toFiniteNumber(config["progressUpdateThresholdHours"]);
						const thresholdSeconds = hours !== null && hours > 0 ? Math.round(hours * 3600) : 7200;
						const latestCompletion = matchingEvents.find((item) => {
							const properties = jsonObject(item.properties);
							return (
								properties !== null && parseProgressPercent(properties["progressPercent"]) === 100
							);
						});
						if (
							latestCompletion &&
							now.getTime() - eventTimestamp(latestCompletion.occurredAt) <= thresholdSeconds * 1000
						) {
							return { reason: "completed_recently" };
						}
					}
					pending.set(fingerprint, [
						...(pending.get(fingerprint) ?? []),
						{ ...admitted, createdAt: now.toISOString() },
					]);
					return {
						reason: parsed !== null && parsed > maximum ? "normalized_completion" : "admitted",
						event: event.continuousProgress
							? { ...admitted, coalescing: { kind: "boundary" as const } }
							: admitted,
					};
				});
				const decision = yield* decideProgress();
				yield* host.log([
					{
						level: "debug",
						message: "Integration progress admission",
						attributes: {
							...attribution,
							entityId,
							claimKey,
							eventIndex,
							entitySchemaSlug,
							reason: decision.reason,
							itemIndex: group.itemIndex,
						},
					},
				]);
				if (decision.event) {
					events.push(decision.event);
				}
			}
			entityGroups.push({ ...group, events });
		}
		return { ...input, entityGroups };
	});
