import { executeRyotqlRecipe, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { DateTime, Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	gte,
	inArray,
	join,
	literal,
	lt,
	parameters,
	readAllPages,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";

import { catalogMessage } from "../../shared/messages.generated";
import { importEntityRefKey, keepGroupEvents, playedIn } from "./groups";
import type { MediaImportBatchEntityGroup } from "./schemas";

const required = { required: true } as const;

const recordedPlaysRecipe = (() => {
	const args = parameters({
		fields: {
			from: {
				type: "datetime",
				validation: required,
				description: "Earliest play to read",
				label: catalogMessage("query-parameter.from"),
			},
			until: {
				type: "datetime",
				validation: required,
				description: "Plays before this are read",
				label: catalogMessage("query-parameter.until"),
			},
			externalIds: {
				type: "array",
				validation: required,
				description: "Provider IDs of the titles",
				label: catalogMessage("query-parameter.ids"),
				items: {
					type: "string",
					description: "Provider ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const event = table("event", "play");
	const entity = table("entity", "playedTitle");
	const provider = table("sandboxProvider", "playedProvider");
	return defineRecipe({
		parameters: args.schema,
		map: ({ plays }) => Result.succeed(plays),
		queries: {
			plays: selectedRows(event, {
				limit: 100,
				orderBy: [ascending(column(event, "id"))],
				joins: [
					join("inner", entity, eq(column(event, "entityId"), column(entity, "id"))),
					join("inner", provider, eq(column(entity, "providerId"), column(provider, "id"))),
				],
				selection: {
					providerSlug: selectedField(column(provider, "slug"), Schema.String),
					occurredAt: selectedField(column(event, "occurredAt"), Schema.String),
					externalId: selectedField(column(entity, "externalId"), Schema.String),
					entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
				},
				where: and(
					schemaOwnerPredicate(entity, "entitySchemaPluginId", { kind: "self" }),
					inArray(column(event, "eventSchemaSlug"), [literal("progress"), literal("complete")]),
					inArray(column(entity, "externalId"), args.list("externalIds")),
					gte(column(event, "occurredAt"), args.value("from")),
					lt(column(event, "occurredAt"), args.value("until")),
				),
			}),
		},
	});
})();

const isoOf = (milliseconds: number) => DateTime.formatIso(DateTime.makeUnsafe(milliseconds));

/** Leaves out the plays of a title that Ryot already has one for in their `unlessPlayedIn` span. */
export const withoutRecordedPlays = Effect.fn(function* (
	groups: readonly MediaImportBatchEntityGroup[],
	host: Pick<ScriptHost, "executeRyotql">,
) {
	const spans = groups.flatMap(({ events }) =>
		events.flatMap((event) => event.unlessPlayedIn ?? []),
	);
	if (!spans.length) {
		return groups;
	}
	const externalIds = groups.flatMap(({ events, entityRef }) =>
		entityRef.kind === "resolved" && events.some((event) => event.unlessPlayedIn)
			? [entityRef.externalId]
			: [],
	);
	const { items } = yield* readAllPages((after) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			recordedPlaysRecipe,
			{
				externalIds: [...new Set(externalIds)],
				until: isoOf(Math.max(...spans.map(({ endsAt }) => endsAt))),
				from: isoOf(Math.min(...spans.map(({ startsAt }) => startsAt))),
			},
			{ pages: { plays: { after } } },
		),
	);
	const playedAt = new Map<string, number[]>();
	for (const { occurredAt, ...ref } of items) {
		const key = importEntityRefKey({ ...ref, sourceLabel: "", kind: "resolved" });
		playedAt.set(key, [...(playedAt.get(key) ?? []), Date.parse(occurredAt)]);
	}
	return groups.flatMap((group) =>
		keepGroupEvents(
			group,
			({ unlessPlayedIn }) =>
				unlessPlayedIn === undefined ||
				!playedIn(playedAt.get(importEntityRefKey(group.entityRef)), unlessPlayedIn),
		),
	);
});
