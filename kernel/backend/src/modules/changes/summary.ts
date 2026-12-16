import type {
	ChangeSet,
	ChangeSetSummary,
	ChangeSetSummaryPart,
} from "@ryot-io/contract/modules/changes/change-set";
import type { ManifestText } from "@ryot-io/contract/modules/plugins/manifest-text";
import type { Message } from "@ryot-io/i18n/message";

import { storedManifestText } from "#modules/definitions/text";

type Named = { readonly slug: string; readonly name: Message };

/** The writing revision's schemas, by which a summary names what each part writes. */
type SummaryNames = {
	readonly entitySchemas: ReadonlyArray<Named>;
	readonly signalSchemas: ReadonlyArray<Named>;
	readonly relationshipSchemas: ReadonlyArray<Named>;
	readonly eventSchemas: ReadonlyArray<Named & { readonly entitySchemaSlug: string }>;
};

export const emptySummaryNames: SummaryNames = {
	eventSchemas: [],
	entitySchemas: [],
	signalSchemas: [],
	relationshipSchemas: [],
};

/** One of the change set's own event changes, as preparation resolved its schema. */
type SummaryEvent = {
	readonly kind: "move" | "create" | "update" | "delete";
	readonly draft: { readonly eventSchemaSlug: string; readonly entitySchemaSlug: string };
};

const named = (rows: ReadonlyArray<Named>, slug: string) =>
	rows.find((row) => row.slug === slug)?.name;

const eventParts = {
	move: "events.updates",
	create: "events.creates",
	update: "events.updates",
	delete: "events.deletes",
} as const;

/**
 * How many items each part of a validated change set writes, grouped by the schema they name in
 * `names`. Event changes are counted as preparation resolved them, since updates and deletes name
 * their events by ID.
 */
export const changeSetSummary = (
	changes: ChangeSet,
	events: ReadonlyArray<SummaryEvent>,
	names: SummaryNames,
): ChangeSetSummary => {
	const counts = new Map<
		string,
		{ count: number; name?: ManifestText; readonly part: ChangeSetSummaryPart }
	>();
	const add = (part: ChangeSetSummaryPart, name: Message | undefined, count = 1) => {
		if (count === 0) {
			return;
		}
		const key = `${part}:${name?.key ?? ""}`;
		const current = counts.get(key);
		if (current) {
			current.count += count;
		} else {
			counts.set(key, { part, count, ...(name ? { name: storedManifestText(name) } : {}) });
		}
	};
	const entity = (slug: string) => named(names.entitySchemas, slug);
	const relationship = (slug: string) => named(names.relationshipSchemas, slug);
	if (changes.entity) {
		add("entity", entity(changes.entity.entitySchemaSlug));
	}
	for (const part of ["updates", "deletes", "clears", "merges", "ensures"] as const) {
		for (const item of changes.entities?.[part] ?? []) {
			add(`entities.${part}`, entity(item.entitySchemaSlug));
		}
	}
	for (const { kind, draft } of events) {
		add(
			eventParts[kind],
			names.eventSchemas.find(
				(row) =>
					row.slug === draft.eventSchemaSlug && row.entitySchemaSlug === draft.entitySchemaSlug,
			)?.name,
		);
	}
	for (const upsert of changes.relationships?.upserts ?? []) {
		add("relationships.upserts", relationship(upsert.relationshipSchemaSlug));
	}
	for (const item of changes.relationships?.deletes ?? []) {
		add(
			"relationships.deletes",
			"relationshipSchemaSlug" in item ? relationship(item.relationshipSchemaSlug) : undefined,
		);
	}
	for (const item of changes.globalEntities ?? []) {
		add("globalEntities", entity(item.entitySchemaSlug));
	}
	for (const group of changes.globalRelationships ?? []) {
		add(
			"globalRelationships",
			relationship(group.relationshipSchemaSlug),
			group.relationships.length,
		);
	}
	for (const signal of changes.signals ?? []) {
		add("signals", named(names.signalSchemas, signal.schemaSlug));
	}
	add("notifications", undefined, changes.notifications?.length ?? 0);
	add("settings", undefined, Object.keys(changes.settings ?? {}).length);
	add("folds", undefined, changes.folds?.entityIds.length ?? 0);
	add("populationRequests", undefined, changes.populationRequests?.length ?? 0);
	return { status: "valid", counts: [...counts.values()] };
};
