import {
	deleteEventChange,
	executeRyotqlRecipe,
	expectedEventFields,
	type ScriptHost,
} from "@ryot-io/plugin-backend-sdk/core";
import { reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Array, Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	eventSchemaPredicate,
	inArray,
	join,
	or,
	parameters,
	readAllPages,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, EventId } from "@ryot-io/plugin-kit/schema";

import {
	mediaActivityDeclaredProperties,
	mediaActivityEntitySchemaSlugs,
	mediaActivityEventSchemaSlugs,
} from "../../shared/media-activity-fields";
import type { MediaEventSnapshot } from "../../shared/media-activity-operations";
import { mediaLibraryMemberEntitySchemaSlugs } from "../../shared/media-schema-slugs";
import { catalogMessage } from "../../shared/messages.generated";

type EditableCombination = readonly [entitySchemaSlug: string, eventSchemaSlug: string];

const MEDIA_EDIT_PAGE_SIZE = 100;

export const activityCombinations: readonly EditableCombination[] =
	mediaActivityEntitySchemaSlugs.flatMap((entity) =>
		mediaActivityEventSchemaSlugs.flatMap((event) =>
			mediaActivityDeclaredProperties(entity, event) === undefined
				? []
				: [[entity, event] as const],
		),
	);

export const reviewCombinations: readonly EditableCombination[] =
	mediaLibraryMemberEntitySchemaSlugs.map((entity) => [entity, "review"] as const);
const editIdsParameters = parameters({
	fields: {
		ids: {
			type: "array",
			description: "ids to read",
			validation: { required: true },
			label: catalogMessage("query-parameter.ids"),
			items: {
				type: "string",
				description: "Selected ID",
				label: catalogMessage("query-parameter.id"),
			},
		},
	},
});

const editVisibleRecipe = (() => {
	const visible = table("event", "editVisibleEvent");
	return defineRecipe({
		parameters: editIdsParameters.schema,
		map: ({ visible: seen }) => Result.succeed(seen),
		queries: {
			visible: selectedRows(visible, {
				limit: MEDIA_EDIT_PAGE_SIZE,
				orderBy: [ascending(column(visible, "id"))],
				where: inArray(column(visible, "id"), editIdsParameters.list("ids")),
				selection: { id: selectedField(column(visible, "id"), Schema.String) },
			}),
		},
	});
})();

const editTargetsRecipe = (input: { readonly combinations: readonly EditableCombination[] }) => {
	const event = table("event", "editTargetEvent");
	const entity = table("entity", "editTargetEntity");
	return defineRecipe({
		parameters: editIdsParameters.schema,
		map: ({ allowed }) => Result.succeed(allowed),
		queries: {
			allowed: selectedRows(event, {
				limit: MEDIA_EDIT_PAGE_SIZE,
				orderBy: [ascending(column(event, "id"))],
				joins: [join("inner", entity, eq(column(event, "entityId"), column(entity, "id")))],
				where: and(
					inArray(column(event, "id"), editIdsParameters.list("ids")),
					or(
						...input.combinations.map(([entitySlug, eventSlug]) =>
							eventSchemaPredicate(event, entity, entitySlug, eventSlug, { kind: "self" }),
						),
					),
				),
				selection: {
					id: selectedField(column(event, "id"), Schema.String),
					entityId: selectedField(column(event, "entityId"), EntityId),
					occurredAt: selectedField(column(event, "occurredAt"), Schema.String),
					eventSchemaSlug: selectedField(column(event, "eventSchemaSlug"), Schema.String),
					entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
					sessionEntityId: selectedField(column(event, "sessionEntityId"), Schema.NullOr(EntityId)),
					properties: selectedField(
						column(event, "properties"),
						Schema.Record(Schema.String, Schema.Json),
					),
				},
			}),
		},
	});
};
export type EditTarget = {
	readonly id: string;
	readonly entityId: EntityId;
	readonly occurredAt: string;
	readonly eventSchemaSlug: string;
	readonly entitySchemaSlug: string;
	readonly sessionEntityId: null | EntityId;
	readonly properties: { readonly [key: string]: Schema.Json };
};

/**
 * Visible records of the allowed media schemas among `ids`. A visible record of any other schema
 * rejects the request; ids that resolve to nothing are absent from the result.
 */
export const loadEditTargets = (
	host: Pick<ScriptHost, "executeRyotql">,
	ids: readonly string[],
	combinations: readonly EditableCombination[],
	disallowed: LocalMessage,
) =>
	Effect.gen(function* () {
		const targets: EditTarget[] = [];
		const recipe = editTargetsRecipe({ combinations: combinations });
		for (const chunk of Array.chunksOf(ids, MEDIA_EDIT_PAGE_SIZE)) {
			const allowed = yield* readAllPages((after) =>
				executeRyotqlRecipe(
					host.executeRyotql,
					recipe,
					{ ids: chunk },
					{ pages: { allowed: { after } } },
				),
			);
			const visible = yield* readAllPages((after) =>
				executeRyotqlRecipe(
					host.executeRyotql,
					editVisibleRecipe,
					{ ids: chunk },
					{ pages: { visible: { after } } },
				),
			);
			const allowedIds = new Set(allowed.items.map(({ id }) => id));
			if (visible.items.some(({ id }) => !allowedIds.has(id))) {
				return yield* reject(disallowed);
			}
			targets.push(...allowed.items);
		}
		return targets;
	});

export const deleteTargetChanges = (ids: readonly string[], expected?: MediaEventSnapshot) => ({
	events: {
		changes: ids.map((id) =>
			deleteEventChange(
				EventId.make(id),
				expected === undefined ? undefined : expectedEventFields(expected),
			),
		),
	},
});

export const requireDeclaredProperties = (
	target: EditTarget,
	declared: undefined | readonly string[],
) =>
	declared !== undefined && Object.keys(target.properties).every((key) => declared.includes(key))
		? Effect.void
		: reject(catalogMessage("rejection.record.uneditable"));
