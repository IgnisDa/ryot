import { executeRyotqlRecipe, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	exists,
	inArray,
	literal,
	parameters,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { mediaContainmentSlugs } from "../../shared/media-entity-editors";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaUserDataContract } from "../../shared/operation-contracts";

/** Titles, seasons and episodes one change set can delete. */
const MAX_DELETED = 100;

const ownPartsRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			entityIds: {
				type: "array",
				validation: { required: true },
				label: catalogMessage("query-parameter.entities"),
				description: "Titles or seasons to read the parts of",
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const part = table("entity", "part");
	const containment = table("relationship", "containment");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ parts }) => Result.succeed(parts.items),
		queries: {
			parts: selectedRows(part, {
				limit: MAX_DELETED,
				orderBy: [ascending(column(part, "id"))],
				selection: {
					entityId: selectedField(column(part, "id"), EntityId),
					entitySchemaSlug: selectedField(column(part, "entitySchemaSlug"), Schema.String),
				},
				where: and(
					eq(column(part, "ownership"), literal("own")),
					schemaOwnerPredicate(part, "entitySchemaPluginId", { kind: "self" }),
					exists(containment, {
						where: and(
							eq(column(containment, "targetEntityId"), column(part, "id")),
							inArray(column(containment, "sourceEntityId"), inputParameters.list("entityIds")),
							inArray(
								column(containment, "relationshipSchemaSlug"),
								mediaContainmentSlugs.map((slug) => literal(slug)),
							),
						),
					}),
				),
			}),
		},
	});
})();

/** The title and every season and episode under it, so none of them outlives it. */
const titleWithParts = Effect.fn(function* (
	host: Pick<ScriptHost, "executeRyotql">,
	title: { readonly entityId: EntityId; readonly entitySchemaSlug: string },
) {
	const found = new Map([[title.entityId, title]]);
	let pending = [title.entityId];
	while (pending.length > 0) {
		const parts = yield* executeRyotqlRecipe(host.executeRyotql, ownPartsRecipe, {
			entityIds: pending,
		});
		const added = parts.filter(({ entityId }) => !found.has(entityId));
		for (const part of added) {
			found.set(part.entityId, part);
		}
		if (found.size > MAX_DELETED) {
			return yield* reject(catalogMessage("rejection.title.too-many-parts"));
		}
		pending = added.map(({ entityId }) => entityId);
	}
	return [...found.values()];
});

export default defineOperation({
	name: "Manage media user data",
	contract: mediaUserDataContract,
	public: {
		demoAccess: "protected",
		hints: { destructive: true, idempotent: false },
		title: "Remove or merge title history, or delete a title",
		description:
			"Remove media library membership and personal history, merge that data into another title, or delete a title the user created with its seasons and episodes. Existing user data may be permanently deleted.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			if (input.action === "merge") {
				return {
					output: {},
					changes: {
						entities: {
							merges: [
								{
									entitySchemaSlug: input.entitySchemaSlug,
									mergeFrom: EntityId.make(input.mergeFrom),
									mergeInto: EntityId.make(input.mergeInto),
								},
							],
						},
					},
				};
			}
			const title = {
				entityId: EntityId.make(input.entityId),
				entitySchemaSlug: input.entitySchemaSlug,
			};
			return {
				output: {},
				changes: {
					entities:
						input.action === "remove"
							? { clears: [title] }
							: { deletes: yield* titleWithParts(host, title) },
				},
			};
		}),
});
