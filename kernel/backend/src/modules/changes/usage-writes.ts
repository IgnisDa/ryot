import type { AutomationEventDraft } from "@ryot-io/contract/modules/automations/lifecycle";

import type { EventMutation } from "#modules/events/mutations";
import type { UsageWrite } from "#platform/usage";

import type { Changes } from "./changes";

const eventChanges = {
	move: "changed",
	create: "added",
	update: "changed",
	delete: "removed",
} as const satisfies Record<EventMutation["kind"], UsageWrite["change"]>;

/**
 * The person's own items and events a commit wrote, for usage statistics. Provider data, cascades and
 * events other than those relationship changes recorded for the kernel's collections are left out.
 */
export const usageWrites = (input: {
	readonly changes: Changes;
	readonly pluginId: null | string;
	readonly recorded: ReadonlySet<string>;
	readonly events: ReadonlyArray<{
		readonly change: EventMutation;
		readonly draft: AutomationEventDraft;
	}>;
}): ReadonlyArray<UsageWrite> => {
	const { entity, events, entities, relationships } = input.changes;
	const own = new Set((events?.changes ?? []).map(({ itemIdentity }) => itemIdentity));
	const item =
		(change: UsageWrite["change"]) =>
		(write: {
			readonly kernelCollection?: true;
			readonly entitySchemaSlug: string;
		}): UsageWrite => ({
			change,
			entity: write.entitySchemaSlug,
			pluginId: write.kernelCollection ? null : input.pluginId,
		});
	return [
		...(entity === undefined
			? []
			: [item(entity.target.kind === "create" ? "added" : "changed")(entity)]),
		...(entities?.creates ?? []).map(item("added")),
		...(entities?.updates ?? []).map(item("changed")),
		...(entities?.deletes ?? []).map(item("removed")),
		...input.events.flatMap(({ draft, change }) =>
			own.has(change.itemIdentity)
				? [
						{
							event: draft.eventSchemaSlug,
							entity: draft.entitySchemaSlug,
							change: eventChanges[change.kind],
							pluginId: draft.eventSchemaPluginId,
						},
					]
				: [],
		),
		...(relationships?.events ?? []).flatMap((event) =>
			event.kernelCollection && input.recorded.has(event.itemIdentity)
				? [
						{
							pluginId: null,
							entity: "collection",
							change: "added" as const,
							event: event.eventSchemaSlug,
						},
					]
				: [],
		),
	];
};
