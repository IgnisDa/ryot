import {
	mediaMonitoringDisableRecipe,
	mediaMonitoringEnableRecipe,
} from "@ryot-io/media-plugin/contracts/operation-recipes";
import { mediaMonitoringStatusQuery } from "@ryot-io/media-plugin/shared/media-monitoring-operations";
import { declaredQuerySource } from "@ryot-io/media-plugin/shared/plugin-identity";
import {
	aggregate,
	and,
	column,
	document,
	eq,
	join,
	literal,
	measure,
	table,
} from "@ryot-io/ryotql";
import { Duration, Effect, Schema } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import { getApiClient } from "~/fixtures/kernel/contract-client";
import { getEntity } from "~/fixtures/kernel/entities";
import { invokeOperation } from "~/fixtures/kernel/operations";
import { pollUntil } from "~/fixtures/kernel/polling";
import { executeRyotQL, requireRyotQLValue } from "~/fixtures/kernel/ryotql";
import { assertCondition } from "~/support/assertions";

import { findMediaEntitySchema, mediaFixtureInstallation } from "./entity-schemas";

const CRON_TRIGGER_ATTEMPTS = 3;
const CRON_TRIGGER_RETRY_DELAY = Duration.millis(5_000);

/** Triggers a Media cron until it runs, then waits for it to repopulate the entity. */
export const triggerCronAndWaitForEntity = (
	auth: { client: Client },
	entityId: string,
	cronSlug: "media-monitoring" | "media-suggestion-sources" = "media-monitoring",
) =>
	Effect.gen(function* () {
		const previousPopulatedAt = (yield* getEntity(auth.client, entityId)).populatedAt;
		const pluginId = (yield* mediaFixtureInstallation(auth.client.target)).id;
		let lastCron: unknown;
		let refreshed = false;
		for (let attempt = 1; attempt <= CRON_TRIGGER_ATTEMPTS; attempt += 1) {
			const cron = yield* getApiClient(auth.client.target).adminCall((c) =>
				c.testSupport.triggerPluginCron({ payload: { pluginId, cronSlug } }),
			);
			lastCron = cron;
			if (cron.status === "executed") {
				refreshed = true;
				break;
			}
			const currentPopulatedAt = (yield* getEntity(auth.client, entityId)).populatedAt;
			if (currentPopulatedAt !== previousPopulatedAt) {
				refreshed = true;
				break;
			}
			if (attempt < CRON_TRIGGER_ATTEMPTS) {
				yield* Effect.sleep(CRON_TRIGGER_RETRY_DELAY);
			}
		}
		assertCondition(
			refreshed,
			`Media cron ${cronSlug} failed after ${CRON_TRIGGER_ATTEMPTS} attempts: ${yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(lastCron)}`,
		);
		yield* pollUntil(
			`media cron ${cronSlug} entity refresh`,
			getEntity(auth.client, entityId).pipe(
				Effect.map((entity) =>
					entity.populatedAt !== previousPopulatedAt ? entity.populatedAt : null,
				),
			),
		);
	});

export const getMediaMonitoringStatus = (client: Client, entityId: string) =>
	executeRyotQL(client, {
		arguments: { entityIds: [entityId] },
		source: declaredQuerySource("media-monitoring-status"),
	}).pipe(
		Effect.flatMap((response) =>
			Effect.fromResult(mediaMonitoringStatusQuery.decode(response)).pipe(Effect.orDie),
		),
		Effect.flatMap(({ items }) => singleResult(items.items)),
	);

export const enableMediaMonitoring = (client: Client, entityId: string) =>
	invokeOperation(client, mediaMonitoringEnableRecipe, { entityIds: [entityId] }).pipe(
		Effect.flatMap(({ results }) => singleResult(results)),
	);

export const disableMediaMonitoring = (client: Client, entityId: string) =>
	invokeOperation(client, mediaMonitoringDisableRecipe, { entityIds: [entityId] }).pipe(
		Effect.flatMap(({ results }) => singleResult(results)),
	);

const singleResult = <Result>(results: readonly Result[]): Effect.Effect<Result> =>
	results[0]
		? Effect.succeed(results[0])
		: Effect.die("Media monitoring returned no aligned result");

export const countMediaMonitoringRelationships = (input: {
	client: Client;
	entityId: string;
	entitySchemaSlug: string;
}) =>
	Effect.gen(function* () {
		const { pluginId } = yield* findMediaEntitySchema(input.client, input.entitySchemaSlug);
		const relationship = table("relationship", "relationship");
		const media = table("entity", "media");
		const mediaLibrary = table("entity", "mediaLibrary");
		const result = yield* executeRyotQL(input.client, {
			source: {
				kind: "inline",
				document: document({
					relationships: aggregate(relationship, {
						measures: [measure("count", { function: "count" })],
						joins: [
							join("inner", media, eq(column(relationship, "sourceEntityId"), column(media, "id"))),
							join(
								"inner",
								mediaLibrary,
								eq(column(relationship, "targetEntityId"), column(mediaLibrary, "id")),
							),
						],
						where: and(
							eq(column(relationship, "relationshipSchemaSlug"), literal("media-monitoring")),
							eq(column(relationship, "relationshipSchemaPluginId"), literal(pluginId)),
							eq(column(media, "id"), literal(input.entityId)),
							eq(column(media, "entitySchemaSlug"), literal(input.entitySchemaSlug)),
							eq(column(media, "entitySchemaPluginId"), literal(pluginId)),
							eq(column(mediaLibrary, "entitySchemaSlug"), literal("media-library")),
							eq(column(mediaLibrary, "entitySchemaPluginId"), literal(pluginId)),
						),
					}),
				}),
			},
		});
		const relationships = result.data.relationships;
		if (relationships?.type !== "aggregate") {
			throw new Error("Expected 'relationships' aggregate");
		}
		const count = relationships.items[0];
		return count ? requireRyotQLValue(count, "count") : 0;
	});
