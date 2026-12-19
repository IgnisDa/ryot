import type { UserId } from "@ryot-io/contract/schema/brands";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { sql } from "drizzle-orm";
import { Effect } from "effect";

import type { PreparedEventChanges } from "#modules/events/mutations";
import type { DatabaseSession } from "#platform/db/session";

export const filterRepeatedImports = Effect.fnUntraced(function* (
	session: DatabaseSession["Service"],
	userId: UserId,
	items: PreparedEventChanges["items"],
) {
	const outcomes = new Map<string, Message>();
	const candidates = items.flatMap(({ draft, change }) => {
		if (change.kind !== "create" || !draft.eventSchemaPluginId) {
			return [];
		}
		return Object.entries(draft.properties).flatMap(([field, value]) => {
			if (typeof value !== "string") {
				return [];
			}
			const prefix = /^occurrence:[a-z0-9-]+:[a-zA-Z0-9_-]+:/.exec(value)?.[0];
			if (!prefix) {
				return [];
			}
			return [
				{
					value,
					field,
					prefix,
					slug: draft.eventSchemaSlug,
					identity: change.itemIdentity,
					entity: draft.entitySchemaSlug,
					plugin: draft.eventSchemaPluginId,
				},
			];
		});
	});
	if (!candidates.length) {
		return outcomes;
	}
	yield* session.acquireUserWriteLock(userId);
	const matches = yield* session.run((db) =>
		db.execute<{ identity: string; previous: null | string }>(
			sql`
select input.identity,previous.value as previous
from jsonb_to_recordset(${stableStringify(candidates)}::jsonb) input(identity text, field text, prefix text, plugin text, entity text, slug text)
join plugin p on p.id=input.plugin
join definition_entity_schema de on de.plugin_revision_id=p.active_revision_id and de.slug=input.entity
join definition_event_schema d on d.entity_schema_id=de.id and d.slug=input.slug and d.history->>'importedBy'=input.field
left join lateral (
select e.properties->>input.field as value from event e join entity x on x.id=e.entity_id
where e.user_id=${userId} and e.event_schema_plugin_id=input.plugin and e.event_schema_slug=input.slug
and x.entity_schema_slug=input.entity and starts_with(e.properties->>input.field,input.prefix) limit 1
) previous on true`,
			"objects",
		),
	);
	const prior = new Map(matches.map((row) => [row.identity, row.previous]));
	const seen = new Map<string, string>();
	for (const candidate of candidates) {
		const { slug, value, plugin, entity, prefix, identity } = candidate;
		if (!prior.has(identity)) {
			continue;
		}
		const key = stableStringify([plugin, entity, slug, prefix]);
		const previous = prior.get(identity) ?? seen.get(key);
		if (previous) {
			outcomes.set(
				identity,
				previous === value
					? kernelMessage("error.source.repeat")
					: kernelMessage("error.source.changed"),
			);
		} else {
			seen.set(key, value);
		}
	}
	return outcomes;
});
