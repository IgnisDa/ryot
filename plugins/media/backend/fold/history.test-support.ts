import type { EventChange } from "@ryot-app/plugin-backend-sdk/core";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { FoldEventChange } from "@ryot-app/plugin-backend-sdk/folds";
import { assert } from "@ryot-app/testing/assert";

import type { FoldEvent } from "./events";

const find = (list: ReadonlyArray<FoldEvent>, id: string) => {
	const found = list.find((value) => value.id === id);
	assert(found);
	return found;
};

/**
 * Applies a fold's history changes as the kernel would, naming created events by item identity and
 * capturing each order anchor as it stood before the changes. An output off its anchor's entity is
 * on the subject.
 */
export const applyHistoryChanges = (
	events: ReadonlyArray<FoldEvent>,
	changes: ReadonlyArray<EventChange>,
	subjectSchemaSlug: string,
) => {
	let next = [...events];
	const anchored = (
		entityId: string,
		orderAfter: { readonly suffix: string; readonly eventId: string },
	) => {
		const anchor = find(events, orderAfter.eventId);
		return {
			orderCreatedAt: anchor.orderCreatedAt,
			orderKey: `${anchor.orderKey}~${orderAfter.suffix}`,
			entitySchemaSlug: entityId === anchor.entityId ? anchor.entitySchemaSlug : subjectSchemaSlug,
		};
	};
	for (const change of changes) {
		if (change.kind === "delete") {
			next = next.filter(({ id }) => id !== change.eventId);
		} else if (change.kind === "create") {
			const { entity, session, orderAfter, occurredAt } = change;
			assert(entity.kind === "existing" && session?.kind !== "root" && orderAfter && occurredAt);
			next.push({
				...anchored(entity.entityId, orderAfter),
				occurredAt,
				revision: 0,
				entityId: entity.entityId,
				eventSchemaSlug: "complete",
				properties: change.properties,
				id: `derived-${change.itemIdentity}`,
				sessionEntityId: session?.entityId ?? null,
			});
		} else {
			const current = find(next, change.item.eventId);
			const { patch } = change.item;
			const entityId = patch.entityId ?? current.entityId;
			const properties = Object.fromEntries(
				Object.entries({ ...current.properties, ...patch.properties?.set }).filter(
					([key]) => patch.properties?.remove.includes(key) !== true,
				),
			);
			next = next.map((value) =>
				value.id === current.id
					? {
							...current,
							entityId,
							properties,
							revision: current.revision + 1,
							occurredAt: patch.occurredAt ?? current.occurredAt,
							sessionEntityId:
								patch.sessionEntityId === undefined
									? current.sessionEntityId
									: patch.sessionEntityId,
							...(patch.orderAfter ? anchored(entityId, patch.orderAfter) : {}),
						}
					: value,
			);
		}
	}
	return next;
};

/** The kernel's change list from one history to the next: one image pair per event that differs. */
export const imagesBetween = (
	before: ReadonlyArray<FoldEvent>,
	after: ReadonlyArray<FoldEvent>,
) => {
	const old = new Map(before.map((event) => [event.id, event]));
	const now = new Map(after.map((event) => [event.id, event]));
	const ids = [...new Set([...old.keys(), ...now.keys()])].sort();
	return Effect.forEach(
		ids.filter((id) => !Bun.deepEquals(old.get(id) ?? null, now.get(id) ?? null)),
		(id) =>
			Schema.decodeEffect(FoldEventChange)({
				after: now.get(id) ?? null,
				before: old.get(id) ?? null,
			}),
	);
};
