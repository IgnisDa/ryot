import {
	type AutomationPopulationContext,
	AutomationRun,
	type AutomationTriggerPayload,
	type ScriptRun,
} from "@ryot-io/contract/modules/automations/lifecycle";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { decodeStoredSchema } from "@ryot-io/contract/schema/core";
import { JsonValue } from "@ryot-io/contract/schema/json";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { inArray, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";

import { redactPluginConfig } from "#modules/plugins/configuration/redaction";
import { ScriptRunRepository } from "#modules/scripts/history/repository";
import { DatabaseSession } from "#platform/db/session";
import { pluginRevision } from "#schema/tables/core";

/** The largest redacted trigger payload a run keeps for its history. */
export const AUTOMATION_HISTORY_PAYLOAD_BYTES = 32_768;

/** An after-hook script run read as the automation run it records. */
export const toAutomationRun = (run: ScriptRun) =>
	decodeStoredSchema(
		{
			id: run.id,
			status: run.status,
			hookName: run.hookName,
			hookSlug: run.hookSlug,
			pluginId: run.pluginId,
			queuedAt: run.queuedAt,
			startedAt: run.startedAt,
			triggerId: run.triggerId,
			finishedAt: run.finishedAt,
			scriptSlug: run.scriptSlug,
			skipReason: run.skipReason,
			targetOwners: run.targetOwners,
			sandboxScriptId: run.sandboxScriptId,
			executionUserId: run.executionUserId,
			pluginRevisionId: run.pluginRevisionId,
			artifactsExpireAt: run.artifactsExpireAt,
			scriptContentHash: run.scriptContentHash,
			pluginConfigRevisionId: run.pluginConfigRevisionId,
		},
		AutomationRun,
		`Invalid automation run ${run.id}`,
	);

const jsonBytes = (value: JsonValue) => Buffer.byteLength(JSON.stringify(value), "utf8");

type PinnedSchemas = Pick<
	PluginManifest,
	"entitySchemas" | "signalSchemas" | "relationshipSchemas"
>;

const properties = (
	schema: undefined | PropertySchema<unknown>,
	values: Readonly<Record<string, unknown>>,
) => (schema ? redactPluginConfig(schema, values).config : {});

const toJsonValue = (value: unknown) =>
	Schema.decodeUnknownEffect(JsonValue)(value).pipe(Effect.orDie);

export const redactAutomationHistoryPayload = Effect.fnUntraced(function* (
	payload: AutomationTriggerPayload,
	manifest: null | PinnedSchemas,
	pluginId: AutomationRun["pluginId"],
): Effect.fn.Return<JsonValue> {
	const entitySchema = (slug: string) =>
		manifest?.entitySchemas.find((schema) => schema.slug === slug);
	if (payload.resource === "signal") {
		const signalSchema =
			payload.signalSchemaPluginId === pluginId
				? manifest?.signalSchemas.find((schema) => schema.slug === payload.signalSchemaSlug)
				: undefined;
		return yield* toJsonValue({
			...payload,
			properties: properties(signalSchema?.propertiesSchema, payload.properties),
		});
	}
	if (payload.resource === "provider-entity-import") {
		return payload;
	}
	const redactPopulation = (population: AutomationPopulationContext) =>
		population.parentEntity
			? {
					...population,
					parentEntity: {
						...population.parentEntity,
						properties: properties(
							entitySchema(population.parentEntity.entitySchemaSlug)?.propertiesSchema,
							population.parentEntity.properties,
						),
					},
				}
			: population;
	if (payload.operation === "batch") {
		return yield* toJsonValue({
			...payload,
			items: yield* Effect.forEach(payload.items, (item) =>
				redactAutomationHistoryPayload(item, manifest, pluginId),
			),
		});
	}
	const snapshot = (value: Readonly<Record<string, unknown>>) => {
		let schema: undefined | PropertySchema<unknown>;
		if (payload.resource === "entity") {
			schema = entitySchema(String(value["entitySchemaSlug"]))?.propertiesSchema;
		} else if (payload.resource === "event") {
			schema = entitySchema(String(value["entitySchemaSlug"]))?.eventSchemas.find(
				(event) => event.slug === value["eventSchemaSlug"],
			)?.propertiesSchema;
		} else {
			schema = manifest?.relationshipSchemas.find(
				(relationship) => relationship.slug === value["relationshipSchemaSlug"],
			)?.propertiesSchema;
		}
		const values = value["properties"];
		return { ...value, properties: properties(schema, isObjectRecord(values) ? values : {}) };
	};
	const result: Record<string, unknown> = { ...payload };
	if ("before" in payload) {
		result["before"] = snapshot(payload.before);
	}
	if ("after" in payload) {
		result["after"] = snapshot(payload.after);
	}
	if ("population" in payload && payload.population) {
		result["population"] = redactPopulation(payload.population);
	}
	return yield* toJsonValue(result);
});

/**
 * Records a trigger's planned runs as queued after-hook script runs, each keeping its trigger payload redacted
 * by its pinned plugin revision's schemas. A run already recorded under an ID must match the planned one.
 */
export const recordQueuedRuns = Effect.fn("recordQueuedRuns")(function* (
	runs: ReadonlyArray<AutomationRun>,
	triggerPayload: AutomationTriggerPayload,
) {
	if (
		runs.some(
			(run) =>
				run.status !== "queued" ||
				run.startedAt !== null ||
				run.finishedAt !== null ||
				run.skipReason !== null,
		)
	) {
		return yield* Effect.die("New automation runs must be queued with no execution state");
	}
	const session = yield* DatabaseSession;
	const repository = yield* ScriptRunRepository;
	const revisionIds = [
		...new Set(
			runs.flatMap(({ pluginRevisionId }) => (pluginRevisionId === null ? [] : [pluginRevisionId])),
		),
	];
	const revisions = revisionIds.length
		? yield* session.run((db) =>
				db
					.select({
						id: pluginRevision.id,
						entitySchemas: sql<
							PinnedSchemas["entitySchemas"]
						>`coalesce(${pluginRevision.entitySchemas}, '[]'::jsonb)`,
						signalSchemas: sql<
							PinnedSchemas["signalSchemas"]
						>`coalesce(${pluginRevision.signalSchemas}, '[]'::jsonb)`,
						relationshipSchemas: sql<
							PinnedSchemas["relationshipSchemas"]
						>`coalesce(${pluginRevision.relationshipSchemas}, '[]'::jsonb)`,
					})
					.from(pluginRevision)
					.where(inArray(pluginRevision.id, revisionIds)),
			)
		: [];
	const schemas = new Map(revisions.map((revision) => [revision.id, revision]));
	const histories = new Map<
		string,
		{ historyPayload: null | JsonValue; historyPayloadTruncated: boolean }
	>();
	const values = yield* Effect.forEach(runs, (run) =>
		Effect.gen(function* () {
			const key = stableStringify([run.pluginRevisionId, run.pluginId]);
			let history = histories.get(key);
			if (!history) {
				const manifest =
					run.pluginRevisionId === null ? null : (schemas.get(run.pluginRevisionId) ?? null);
				const redacted = yield* redactAutomationHistoryPayload(
					triggerPayload,
					manifest,
					run.pluginId,
				);
				const truncated = jsonBytes(redacted) > AUTOMATION_HISTORY_PAYLOAD_BYTES;
				history = {
					historyPayloadTruncated: truncated,
					historyPayload: truncated ? null : redacted,
				};
				histories.set(key, history);
			}
			return {
				...history,
				id: run.id,
				hookName: run.hookName,
				hookSlug: run.hookSlug,
				pluginId: run.pluginId,
				queuedAt: run.queuedAt,
				triggerId: run.triggerId,
				scriptSlug: run.scriptSlug,
				kind: "after-hook" as const,
				targetOwners: run.targetOwners,
				executionUserId: run.executionUserId,
				sandboxScriptId: run.sandboxScriptId,
				pluginRevisionId: run.pluginRevisionId,
				artifactsExpireAt: run.artifactsExpireAt,
				scriptContentHash: run.scriptContentHash,
				pluginConfigRevisionId: run.pluginConfigRevisionId,
			};
		}),
	);
	return yield* Effect.forEach(yield* repository.insertQueued(values), toAutomationRun);
});
