import type { AutomationChangePayload } from "@ryot-io/contract/modules/automations/lifecycle";
import type {
	ChangeSet,
	ChangeSetEntity,
	ChangeSetEntityUpdate,
} from "@ryot-io/contract/modules/changes/change-set";
import type {
	ChangeSetEntityReference,
	ChangeSetGlobalEntityReference,
} from "@ryot-io/contract/modules/changes/references";
import type { EventCreate } from "@ryot-io/contract/modules/events/mutations";
import type { CreateEventItem } from "@ryot-io/contract/modules/events/schemas";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { DefinitionOwner } from "@ryot-io/contract/modules/plugins/references";
import {
	type EntityId,
	type EventId,
	EventSchemaSlug,
	type RelationshipId,
	type SandboxProviderId,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import type { EntityMatch } from "#modules/entities/service";
import type { EventMutation } from "#modules/events/mutations";
import type { SchemaDataImpact } from "#modules/plugins/packages/schema-evolution";
import type {
	ReconcileGlobalRelationshipGroup,
	RelationshipWriteResult,
} from "#modules/relationships/mutation-support";
import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";

/**
 * Who may write a part of a script's changes: a pinned plugin's execution with a user, a direct user
 * execution of one, or a system execution of a pinned system plugin.
 */
export type ChangeSetWriter = "user" | "system" | "direct-user";
export type EntityReference =
	ChangeSetEntityReference | { readonly key: string; readonly kind: "keyed" };
export type EventChange<Reference = EntityReference> =
	EventCreateChange<Reference> | Exclude<EventMutation, { readonly kind: "create" }>;

export type GlobalEntityReference =
	| Extract<ChangeSetGlobalEntityReference, { readonly kind: "existing" }>
	| ({ readonly providerId?: SandboxProviderId } & Extract<
			ChangeSetGlobalEntityReference,
			{ readonly kind: "upserted" }
	  >);

/**
 * Who commits changes, which decides whose they are. A kernel writer acts for `actorUserId` and writes
 * in `scopeUserId`'s scope, or the global scope without one, which must be the actor's; it names
 * `owner`'s schemas, the kernel's without one. A script writes under its principal: it acts for its
 * execution user and writes in that user's scope, naming its pinned plugin's schemas and upserting
 * global entities under its provider.
 */
export type ChangesWriter =
	| { readonly kind: "script"; readonly principal: ScriptExecutionPrincipal }
	| {
			readonly kind: "kernel";
			readonly owner?: DefinitionOwner;
			readonly actorUserId: null | UserId;
			readonly scopeUserId: null | UserId;
	  };

export const kernelWriter = (userId: null | UserId, owner?: DefinitionOwner): ChangesWriter => ({
	kind: "kernel",
	actorUserId: userId,
	scopeUserId: userId,
	...(owner === undefined ? {} : { owner }),
});

/**
 * An event create recorded by the relationship change with item identity `relationship`, with the
 * properties `properties` gives for what it wrote, or none for null. It runs no before policies.
 */
export type RelationshipEvent = KernelCollection & {
	readonly occurredAt: string;
	readonly itemIdentity: string;
	readonly relationship: string;
	readonly entity: EntityReference;
	readonly eventSchemaSlug: string;
	readonly properties: (
		written: RelationshipWriteResult,
	) => null | Readonly<Record<string, unknown>>;
};
/**
 * What one writer commits: the parts of a script's `ChangeSet`, so a decoded change set is already
 * `Changes`, and the parts and fields only kernel writers send. A part `CollectionsService` builds
 * carries `kernelCollection` and names the kernel's collection schemas whoever writes it.
 */
export type Changes = {
	readonly folds?: ChangeSet["folds"];
	readonly settings?: ChangeSet["settings"];
	readonly notifications?: ChangeSet["notifications"];
	readonly entity?: undefined | EntityWrite<ChangeSetEntity>;
	readonly populationRequests?: ChangeSet["populationRequests"];
	readonly globalEntities?: undefined | ReadonlyArray<GlobalEntityUpsert>;
	readonly globalRelationships?: undefined | ReadonlyArray<GlobalRelationshipGroup>;
	readonly signals?: undefined | ReadonlyArray<UnknownProperties<Part<"signals">[number]>>;
	readonly events?:
		| undefined
		| (Omit<Part<"events">, "changes"> & { readonly changes: ReadonlyArray<EventChange> });
	/** Changes recorded for `scopeUserId`'s hooks under the writer's authority (kernel writers only). */
	readonly triggers?: ReadonlyArray<{
		readonly scopeUserId: null | UserId;
		readonly change: AutomationChangePayload;
	}>;
	/**
	 * Kernel writers only, naming a plugin owner: what activating `manifest` in place of `base` does
	 * to the owner's stored rows of every user, deleting each removed type's rows, rewriting properties
	 * and dropping user settings, with no policies or triggers.
	 */
	readonly retirements?: {
		readonly base: PluginManifest;
		readonly manifest: PluginManifest;
		readonly impacts: ReadonlyArray<SchemaDataImpact>;
	};
	/**
	 * Related-population bookkeeping on existing provider entities, at the command's time (kernel
	 * writers only): `claims` start each entity's related population under `generation`, and
	 * `relatedPopulated` stamps each entity's related level complete.
	 */
	readonly population?: {
		readonly relatedPopulated?: ReadonlyArray<EntityId>;
		readonly claims?: ReadonlyArray<{ readonly entityId: EntityId; readonly generation: string }>;
	};
	readonly relationships?:
		| undefined
		| {
				readonly events?: ReadonlyArray<RelationshipEvent>;
				/** Kernel writers only, like `events`, the event creates a relationship change records. */
				readonly updates?: ReadonlyArray<RelationshipWrite>;
				readonly ensures?: ReadonlyArray<RelationshipWrite>;
				readonly deletes?: undefined | ReadonlyArray<RelationshipDelete>;
				readonly upserts?: undefined | ReadonlyArray<RelationshipUpsert>;
		  };
	readonly entities?:
		| undefined
		| {
				/** Kernel writers only. */
				readonly creates?: ReadonlyArray<EntityCreate>;
				readonly clears?: undefined | ReadonlyArray<UserDataEntity<EntityItem<"clears">>>;
				readonly merges?: undefined | ReadonlyArray<UserDataEntity<EntityItem<"merges">>>;
				readonly ensures?: undefined | ReadonlyArray<UnknownProperties<EntityItem<"ensures">>>;
				readonly deletes?:
					undefined | ReadonlyArray<EntityItem<"deletes"> & { readonly preserveHistory?: true }>;
				readonly updates?:
					| undefined
					| ReadonlyArray<
							EntityWrite<ChangeSetEntityUpdate> & { readonly populatedAt?: null | string }
					  >;
				/** Existing entities the change set names by `key`, each kept unchanged (kernel writers only). */
				readonly references?: ReadonlyArray<{
					readonly key: string;
					readonly entityId: EntityId;
					readonly itemIdentity?: string;
					readonly entitySchemaSlug: string;
				}>;
		  };
};
/** A part `CollectionsService` builds, which names the kernel collection schemas. */
type KernelCollection = { readonly kernelCollection?: true };
type Part<K extends keyof ChangeSet> = NonNullable<ChangeSet[K]>;
/** A kernel writer's update or ensure, which replaces the properties it writes. */
type RelationshipWrite = Omit<RelationshipUpsert, "propertiesMode">;
type WireGlobalRelationshipGroup = Part<"globalRelationships">[number];
/** Kernel writers pass properties that the write validates against the schema. */
type UnknownProperties<T> = Omit<T, "properties"> & { readonly properties: unknown };
type EntityItem<K extends keyof Part<"entities">> = NonNullable<Part<"entities">[K]>[number];
type RelationshipUpsert = KernelCollection & Keyed<UnknownProperties<RelationshipItem<"upserts">>>;
type RelationshipItem<K extends keyof Part<"relationships">> = NonNullable<
	Part<"relationships">[K]
>[number];
/** Kernel writers pass properties and update baselines that the write validates. */
type EntityWrite<T extends { readonly target: unknown }> = Omit<UnknownProperties<T>, "target"> & {
	readonly target: UnknownExpected<T["target"]>;
};
/** A clear or merge of user data; a kernel writer's `null` schema accepts the entity's own. */
type UserDataEntity<T extends { readonly entitySchemaSlug: string }> = Omit<
	T,
	"entitySchemaSlug"
> & { readonly entitySchemaSlug: null | string };
type UnknownExpected<T> = T extends {
	readonly expected: infer E extends { readonly properties: unknown };
}
	? Omit<T, "expected"> & { readonly expected: UnknownProperties<E> }
	: T;
type Keyed<T extends { readonly source: unknown; readonly target: unknown }> = Omit<
	T,
	"source" | "target"
> & { readonly source: EntityReference; readonly target: EntityReference };

type RelationshipDelete =
	| Extract<RelationshipItem<"deletes">, { readonly relationshipId: RelationshipId }>
	| Keyed<Exclude<RelationshipItem<"deletes">, { readonly relationshipId: RelationshipId }>>;

type EventCreateChange<Reference = EntityReference> = Omit<
	EventCreate,
	"entity" | "session" | "properties"
> & {
	readonly entity: Reference;
	readonly properties: unknown;
	readonly session?: undefined | Reference;
};

/**
 * A provider entity upsert under `provider`, a script's own without one. An existing entity its
 * external ID names is updated when `updateExisting` or while it is an unpopulated stub, and kept
 * otherwise; `preservePopulatedAt` keeps a stored `populatedAt`.
 */
type GlobalEntityUpsert = UnknownProperties<Part<"globalEntities">[number]> & {
	readonly itemIdentity?: string;
	readonly preservePopulatedAt?: true;
	readonly provider?: { readonly updateExisting: boolean; readonly providerId: SandboxProviderId };
};

/**
 * A kernel writer's entity create, which the change set's other parts may reference by `key`. With a
 * provider it keeps the entity its external ID already names unless `updateExisting`; with a `match`
 * it keeps the entity the match finds under its schema, and fails when none is found and the match
 * is `required`.
 */
type EntityCreate = KernelCollection &
	UnknownProperties<Omit<ChangeSetEntity, "target">> & {
		readonly key?: string;
		readonly externalId?: string;
		readonly populatedAt?: null | string;
		readonly match?: EntityMatch & { readonly required: boolean };
		readonly provider?: {
			readonly updateExisting: boolean;
			readonly providerId: SandboxProviderId;
		};
	};

type GlobalRelationshipGroup = Omit<WireGlobalRelationshipGroup, "selector" | "relationships"> &
	Pick<ReconcileGlobalRelationshipGroup, "paging" | "preserveExisting"> & {
		readonly relationships: ReadonlyArray<
			{ readonly source: GlobalEntityReference; readonly target: GlobalEntityReference } & Omit<
				UnknownProperties<WireGlobalRelationshipGroup["relationships"][number]>,
				"source" | "target"
			>
		>;
		readonly selector:
			| Extract<WireGlobalRelationshipGroup["selector"], { readonly type: "self" }>
			| ({ readonly anchor: GlobalEntityReference } & Omit<
					Extract<WireGlobalRelationshipGroup["selector"], { readonly type: "anchored" }>,
					"anchor"
			  >);
	};

type ChangesPart = {
	/** The part writes in a user's scope, so a global commit cannot carry it. */
	readonly user?: true;
	/** The part's name in `ChangeSetRejected`. */
	readonly part: string;
	/** Only a script writer's principal resolves the part. */
	readonly script?: true;
	/** The script writers that may write the part once the changes name it; without one it has its own rule. */
	readonly writer?: ChangeSetWriter;
	/** Whether the changes name the part, even empty, when that differs from `present`. */
	readonly named?: (changes: Changes) => boolean;
	readonly present: (changes: Changes) => boolean;
	readonly schemas?: (changes: Changes) => {
		readonly event?: ReadonlyArray<string>;
		readonly entity?: ReadonlyArray<string>;
		readonly signal?: ReadonlyArray<string>;
		readonly relationship?: ReadonlyArray<string>;
	};
	readonly references?: (changes: Changes) => {
		readonly events?: ReadonlyArray<EventId>;
		readonly relationships?: ReadonlyArray<RelationshipId>;
		readonly entities?: ReadonlyArray<readonly [entityId: EntityId, entitySchemaSlug?: string]>;
	};
};

export const nonEmpty = (items: undefined | ReadonlyArray<unknown>) =>
	items !== undefined && items.length > 0;

const eventCreates = ({ events }: Changes) =>
	(events?.changes ?? []).flatMap((change) => (change.kind === "create" ? [change] : []));

const eventUpdates = ({ events }: Changes) =>
	(events?.changes ?? []).flatMap((change) => (change.kind === "update" ? [change.item] : []));

const existing = (references: ReadonlyArray<undefined | EntityReference>) =>
	references.flatMap((reference) =>
		reference?.kind === "existing" ? [[reference.entityId] as const] : [],
	);

const entitySlugs = (
	items: undefined | ReadonlyArray<{ readonly entitySchemaSlug: null | string }>,
) =>
	(items ?? []).flatMap(({ entitySchemaSlug }) =>
		entitySchemaSlug === null ? [] : [entitySchemaSlug],
	);

const entitiesOfSchema = (
	items:
		| undefined
		| ReadonlyArray<{ readonly entityId: EntityId; readonly entitySchemaSlug: null | string }>,
) =>
	(items ?? []).map(
		({ entityId, entitySchemaSlug }): readonly [entityId: EntityId, entitySchemaSlug?: string] =>
			entitySchemaSlug === null ? [entityId] : [entityId, entitySchemaSlug],
	);

/** The relationship writes that name their schema and endpoints. */
const relationshipWrites = ({ relationships }: Changes) => [
	...(relationships?.upserts ?? []),
	...(relationships?.updates ?? []),
	...(relationships?.ensures ?? []),
	...(relationships?.deletes ?? []).flatMap((item) => ("relationshipId" in item ? [] : [item])),
];

/** The parts of `Changes`, in the order their writers, scopes, schemas and references are checked. */
export const changesParts: ReadonlyArray<ChangesPart> = [
	{ script: true, part: "notifications", present: ({ notifications }) => nonEmpty(notifications) },
	{
		user: true,
		writer: "user",
		part: "events",
		named: ({ events }) => events !== undefined,
		present: ({ events }) => nonEmpty(events?.changes),
		schemas: (changes) => ({
			event: eventCreates(changes).map(({ eventSchemaSlug }) => eventSchemaSlug),
		}),
		references: (changes) => {
			const creates = eventCreates(changes);
			const updates = eventUpdates(changes);
			return {
				entities: [
					...existing(creates.flatMap(({ entity, session }) => [entity, session])),
					...updates.flatMap(({ patch }) =>
						[patch.entityId, patch.sessionEntityId].flatMap((entityId) =>
							entityId ? [[entityId] as const] : [],
						),
					),
					...(changes.events?.baselines ?? []).map(({ entityId }) => [entityId] as const),
				],
				events: [
					...(changes.events?.changes ?? []).flatMap((change) => {
						if (change.kind === "create") {
							return [];
						}
						return [change.kind === "update" ? change.item.eventId : change.eventId];
					}),
					...[...creates, ...updates.map(({ patch }) => patch)].flatMap(({ orderAfter }) =>
						orderAfter ? [orderAfter.eventId] : [],
					),
				],
			};
		},
	},
	{
		script: true,
		part: "events.expected",
		present: ({ events }) => events?.expected !== undefined,
	},
	{
		script: true,
		part: "events.baselines",
		present: ({ events }) => events?.baselines !== undefined,
	},
	{
		user: true,
		writer: "user",
		part: "relationships",
		named: ({ relationships }) => relationships !== undefined,
		schemas: (changes) => ({
			relationship: relationshipWrites(changes).map(
				({ relationshipSchemaSlug }) => relationshipSchemaSlug,
			),
		}),
		present: ({ relationships }) =>
			nonEmpty(relationships?.upserts) ||
			nonEmpty(relationships?.deletes) ||
			nonEmpty(relationships?.updates) ||
			nonEmpty(relationships?.ensures),
		references: (changes) => ({
			entities: existing(
				relationshipWrites(changes).flatMap(({ source, target }) => [source, target]),
			),
			relationships: (changes.relationships?.deletes ?? []).flatMap((item) =>
				"relationshipId" in item ? [item.relationshipId] : [],
			),
		}),
	},
	{
		script: true,
		part: "folds",
		writer: "user",
		present: ({ folds }) => folds !== undefined,
		named: ({ folds }) => folds?.scope === "user",
		references: ({ folds }) => ({
			entities: (folds?.entityIds ?? []).map((entityId) => [entityId] as const),
		}),
	},
	{
		user: true,
		part: "entity",
		writer: "direct-user",
		present: ({ entity }) => entity !== undefined,
		schemas: ({ entity }) => ({ entity: entity ? [entity.entitySchemaSlug] : [] }),
		references: ({ entity }) => ({
			entities:
				entity?.target.kind === "update"
					? [[entity.target.entityId, entity.entitySchemaSlug] as const]
					: [],
		}),
	},
	{
		script: true,
		part: "settings",
		writer: "direct-user",
		named: ({ settings }) => settings !== undefined,
		present: ({ settings }) => settings !== undefined && Object.keys(settings).length > 0,
	},
	{
		writer: "direct-user",
		part: "entities.deletes",
		present: ({ entities }) => nonEmpty(entities?.deletes),
		schemas: ({ entities }) => ({ entity: entitySlugs(entities?.deletes) }),
		references: ({ entities }) => ({ entities: entitiesOfSchema(entities?.deletes) }),
	},
	{
		user: true,
		writer: "direct-user",
		part: "entities.clears",
		present: ({ entities }) => nonEmpty(entities?.clears),
		schemas: ({ entities }) => ({ entity: entitySlugs(entities?.clears) }),
		references: ({ entities }) => ({ entities: entitiesOfSchema(entities?.clears) }),
	},
	{
		user: true,
		writer: "direct-user",
		part: "entities.merges",
		present: ({ entities }) => nonEmpty(entities?.merges),
		schemas: ({ entities }) => ({ entity: entitySlugs(entities?.merges) }),
		references: ({ entities }) => ({
			entities: entitiesOfSchema(
				(entities?.merges ?? []).flatMap(({ mergeFrom, mergeInto, entitySchemaSlug }) => [
					{ entitySchemaSlug, entityId: mergeFrom },
					{ entitySchemaSlug, entityId: mergeInto },
				]),
			),
		}),
	},
	{
		writer: "direct-user",
		part: "entities.updates",
		present: ({ entities }) => nonEmpty(entities?.updates),
		schemas: ({ entities }) => ({ entity: entitySlugs(entities?.updates) }),
		references: ({ entities }) => ({
			entities: (entities?.updates ?? []).map(
				({ target, entitySchemaSlug }) => [target.entityId, entitySchemaSlug] as const,
			),
		}),
	},
	{
		user: true,
		writer: "direct-user",
		part: "entities.ensures",
		present: ({ entities }) => nonEmpty(entities?.ensures),
		schemas: ({ entities }) => ({ entity: entitySlugs(entities?.ensures) }),
	},
	{ part: "entities.creates", present: ({ entities }) => nonEmpty(entities?.creates) },
	{
		user: true,
		part: "entities.references",
		present: ({ entities }) => nonEmpty(entities?.references),
	},
	{
		writer: "system",
		part: "globalEntities",
		present: ({ globalEntities }) => nonEmpty(globalEntities),
		schemas: ({ globalEntities }) => ({ entity: entitySlugs(globalEntities) }),
	},
	{
		writer: "system",
		part: "globalRelationships",
		present: ({ globalRelationships }) => nonEmpty(globalRelationships),
		schemas: ({ globalRelationships = [] }) => ({
			relationship: globalRelationships.map(({ relationshipSchemaSlug }) => relationshipSchemaSlug),
			entity: globalRelationships.flatMap(({ selector }) =>
				selector.type === "self" ? [selector.entitySchemaSlug] : [],
			),
		}),
	},
	{
		part: "signals",
		present: ({ signals }) => nonEmpty(signals),
		schemas: ({ signals = [] }) => ({ signal: signals.map(({ schemaSlug }) => schemaSlug) }),
		references: ({ signals = [] }) => ({
			entities: signals.flatMap(({ subjectEntityId }) =>
				subjectEntityId === undefined ? [] : [[subjectEntityId] as const],
			),
		}),
	},
	{
		user: true,
		script: true,
		part: "populationRequests",
		present: ({ populationRequests }) => nonEmpty(populationRequests),
		references: ({ populationRequests = [] }) => ({
			entities: populationRequests.map((entityId) => [entityId] as const),
		}),
	},
	{ part: "triggers", present: ({ triggers }) => nonEmpty(triggers) },
	{ part: "retirements", present: ({ retirements }) => nonEmpty(retirements?.impacts) },
	{
		part: "population",
		present: ({ population }) =>
			nonEmpty(population?.claims) || nonEmpty(population?.relatedPopulated),
	},
];

/**
 * The event mutation `change` makes, its entity and session resolved by `entityOf`: the one translation
 * of a change set's and a fold's event changes.
 */
export const eventMutation = <Reference, E, R>(
	change: EventChange<Reference>,
	entityOf: (reference: Reference) => Effect.Effect<EntityId, E, R>,
): Effect.Effect<EventMutation, E, R> =>
	change.kind !== "create"
		? Effect.succeed(change)
		: Effect.gen(function* () {
				return {
					kind: "create" as const,
					itemIdentity: change.itemIdentity,
					item: {
						properties: change.properties,
						entityId: yield* entityOf(change.entity),
						eventSchemaSlug: EventSchemaSlug.make(change.eventSchemaSlug),
						...(change.orderAfter ? { orderAfter: change.orderAfter } : {}),
						...(change.occurredAt === undefined ? {} : { occurredAt: change.occurredAt }),
						...(change.session === undefined
							? {}
							: { sessionEntityId: yield* entityOf(change.session) }),
					},
				};
			});

export const eventCreateChange = <Reference>(
	itemIdentity: string,
	event: {
		readonly entity: Reference;
		readonly properties: unknown;
		readonly eventSchemaSlug: string;
		readonly session?: undefined | Reference;
		readonly occurredAt?: string | undefined;
		readonly orderAfter?: EventCreate["orderAfter"];
	},
): EventCreateChange<Reference> => ({
	itemIdentity,
	kind: "create",
	entity: event.entity,
	properties: event.properties,
	eventSchemaSlug: event.eventSchemaSlug,
	...(event.session === undefined ? {} : { session: event.session }),
	...(event.occurredAt === undefined ? {} : { occurredAt: event.occurredAt }),
	...(event.orderAfter === undefined ? {} : { orderAfter: event.orderAfter }),
});

/** Independent event creates of existing entities, identified as `event:<index>` unless given. */
export const eventCreateChanges = (
	items: ReadonlyArray<CreateEventItem>,
	itemIdentities?: ReadonlyArray<string>,
): Changes => ({
	events: {
		changes: items.map((item, index) =>
			eventCreateChange(itemIdentities?.[index] ?? `event:${index}`, {
				properties: item.properties,
				orderAfter: item.orderAfter,
				occurredAt: item.occurredAt,
				eventSchemaSlug: item.eventSchemaSlug,
				entity: { entityId: item.entityId, kind: "existing" as const },
				session:
					item.sessionEntityId === undefined
						? undefined
						: { kind: "existing" as const, entityId: item.sessionEntityId },
			}),
		),
	},
});

export const eventChanges = (changes: ReadonlyArray<EventChange>): Changes => ({
	events: { changes },
});
