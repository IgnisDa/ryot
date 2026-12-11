import { foldRollupSlots } from "@ryot-io/contract/modules/events/folds";
import { projectionKeyValues } from "@ryot-io/contract/modules/plugins/manifest";
import { stampRyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { FoldMarks } from "@ryot-io/kernel-backend/modules/derived-values/marks";
import { unavailableComputedQueriesLayer } from "@ryot-io/kernel-backend/modules/ryotql/computed.test-support";
import { RyotQLService } from "@ryot-io/kernel-backend/modules/ryotql/service";
import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import * as tables from "@ryot-io/kernel-backend/schema/tables/combined";
import { makeAppConfigLayer } from "@ryot-io/kernel-backend/testing/effect";
import { isolatedDatabaseLayer } from "@ryot-io/kernel-backend/testing/isolated-database";
import { seedPluginRevision } from "@ryot-io/kernel-backend/testing/plugin-revision";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import type { AuthoredAppSchema } from "@ryot-io/plugin-kit/schema";
import { DateTime, Effect, Layer, Result } from "effect";

import { mediaEntitySchemas } from "../manifest/schemas/entity";
import { builtinRelationshipSchemas } from "../manifest/schemas/relationship";
import type { ConsumptionContribution } from "../shared/consumption-projection";
import { consumptionRollup, consumptionRollupRow } from "../shared/consumption-rollup";
import {
	librarySummaryKind,
	librarySummaryProperties,
	librarySummarySourceRecipe,
} from "../shared/library-summary";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";

export const mediaPluginId = PluginId.make("media");
export const mediaReference = { kind: "local", pluginId: mediaPluginId } as const;
const mediaUsers = ["owner", "other"] as const;
export type MediaUser = (typeof mediaUsers)[number];

const day = 86_400_000;
/** `days` after today's UTC midnight, the instant a date-only Media publish date stands for. */
export const utcDay = (days: number) => {
	const now = new Date();
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * day);
};

export const libraryId = (user: MediaUser) => `${user}-library`;
const linkId = (user: MediaUser, entityId: string, slug: string) => `${slug}:${user}:${entityId}`;

const datedSchemas = mediaEntitySchemas().filter(({ slug }) =>
	["book", "movie", "anime", "show-episode", "podcast-episode"].includes(slug),
);

const seed = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		db
			.insert(tables.user)
			.values(mediaUsers.map((id) => ({ id, name: id, email: `media-${id}@test.local` }))),
	);
	yield* seedPluginRevision({
		userIds: mediaUsers,
		pluginId: mediaPluginId,
		revisionId: "media-revision",
		packageId: PLUGIN_PACKAGE_ID,
	});
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db
				.insert(tables.definitionEntitySchema)
				.values(
					datedSchemas.map((schema, position) => ({
						position,
						icon: "calendar",
						slug: schema.slug,
						mergeIdentityProperties: [],
						propertiesSchema: { fields: {} },
						pluginRevisionId: "media-revision",
						name: { namespace: "media", key: `entity-schema.${schema.slug}.name` },
						occursAtProperties:
							"occursAtProperties" in schema && schema.occursAtProperties
								? [...schema.occursAtProperties]
								: null,
					})),
				);
			yield* db
				.insert(tables.definitionRelationshipSchema)
				.values({
					position: 0,
					slug: "in-media-library",
					propertiesSchema: { fields: {} },
					pluginRevisionId: "media-revision",
					projection: { propertiesSchema: { fields: {} } },
					name: { namespace: "media", key: "in-media-library" },
				});
			yield* db
				.insert(tables.entity)
				.values(
					mediaUsers.map((userId) => ({
						userId,
						name: "Library",
						id: libraryId(userId),
						entitySchemaSlug: "media-library",
						entitySchemaPluginId: mediaPluginId,
					})),
				);
		}),
	);
});

export const mediaDatabaseLayer = (prefix: string) =>
	Layer.mergeAll(
		RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
		FoldMarks.layer,
		Layer.effectDiscard(seed),
	).pipe(Layer.provideMerge(isolatedDatabaseLayer(prefix)), Layer.provide(makeAppConfigLayer()));

type MediaEntity = {
	readonly id: string;
	readonly slug: string;
	readonly name?: string;
	readonly publishDate?: Date;
	readonly properties?: Record<string, unknown>;
};

/** Global Media entities; the kernel derives a dated entity's `occursAt` from its `publishDate`. */
export const insertEntities = (entities: readonly MediaEntity[]) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db
				.insert(tables.entity)
				.values(
					entities.map((entity) => ({
						id: entity.id,
						entitySchemaSlug: entity.slug,
						name: entity.name ?? entity.id,
						entitySchemaPluginId: mediaPluginId,
						properties: {
							...(entity.publishDate ? { publishDate: entity.publishDate.toISOString() } : {}),
							...entity.properties,
						},
					})),
				),
		);
	});

export const insertRelationships = (
	relationships: ReadonlyArray<{
		readonly id?: string;
		readonly slug: string;
		readonly source: string;
		readonly target: string;
		readonly user?: MediaUser;
		readonly properties?: Record<string, unknown>;
	}>,
) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db
				.insert(tables.relationship)
				.values(
					relationships.map((relationship) => ({
						userId: relationship.user ?? null,
						sourceEntityId: relationship.source,
						targetEntityId: relationship.target,
						relationshipSchemaSlug: relationship.slug,
						relationshipSchemaPluginId: mediaPluginId,
						properties: relationship.properties ?? {},
						id:
							relationship.id ??
							`${relationship.slug}:${relationship.source}:${relationship.target}`,
					})),
				),
		);
	});

/**
 * A show or podcast with its episodes, numbered in order within each season (season 1 unless
 * given); an episode without `days` has no publish date, and one with `airingAt` a known airtime.
 */
export const insertEpisodicTitle = (
	parent: string,
	kind: "show" | "podcast",
	items: ReadonlyArray<{
		readonly id: string;
		readonly days?: number;
		readonly season?: number;
		readonly airingAt?: Date;
	}>,
	properties: Record<string, unknown> = {},
) =>
	Effect.gen(function* () {
		const seasons = [...new Set(items.map(({ season }) => season ?? 1))];
		yield* insertEntities([
			{ id: parent, slug: kind, properties },
			...(kind === "show"
				? seasons.map((season) => ({
						slug: "show-season",
						id: `${parent}-s${season}`,
						properties: { seasonNumber: season },
					}))
				: []),
			...items.map(({ id, days, season, airingAt }, index) => ({
				id,
				slug: `${kind}-episode`,
				...(days === undefined ? {} : { publishDate: utcDay(days) }),
				properties: {
					...(airingAt === undefined ? {} : { airingAt: airingAt.toISOString() }),
					episodeNumber:
						items.slice(0, index).filter((item) => (item.season ?? 1) === (season ?? 1)).length + 1,
				},
			})),
		]);
		yield* insertRelationships(
			kind === "show"
				? [
						...seasons.map((season) => ({
							source: parent,
							slug: "show-to-show-season",
							target: `${parent}-s${season}`,
						})),
						...items.map(({ id, season }) => ({
							target: id,
							slug: "show-season-to-show-episode",
							source: `${parent}-s${season ?? 1}`,
						})),
					]
				: items.map(({ id }) => ({
						target: id,
						source: parent,
						slug: "podcast-to-podcast-episode",
					})),
		);
	});

export const linkToLibrary = (user: MediaUser, slug: string, entityIds: readonly string[]) =>
	insertRelationships(
		entityIds.map((entityId) => ({
			slug,
			user,
			source: entityId,
			target: libraryId(user),
			id: linkId(user, entityId, slug),
		})),
	);

export type MediaEvent = {
	readonly id: string;
	readonly slug: string;
	readonly entityId: string;
	readonly occurredAt: Date;
	readonly user?: MediaUser;
	readonly sessionEntityId?: string;
	readonly properties?: Record<string, unknown>;
};

export const insertEvents = (events: readonly MediaEvent[]) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db
				.insert(tables.event)
				.values(
					events.map((event) => ({
						id: event.id,
						entityId: event.entityId,
						createdAt: event.occurredAt,
						eventSchemaSlug: event.slug,
						occurredAt: event.occurredAt,
						userId: event.user ?? "owner",
						eventSchemaPluginId: mediaPluginId,
						properties: event.properties ?? {},
						sessionEntityId: event.sessionEntityId ?? null,
					})),
				),
		);
	});

export const executeRecipe = <Success, Parameters extends AuthoredAppSchema>(
	user: MediaUser,
	recipe: Recipe<Success, Parameters>,
	argumentsValue: Recipe.Arguments<Recipe<Success, Parameters>>,
	pages?: { readonly [query: string]: { readonly limit: number; readonly after?: string } },
) =>
	Effect.gen(function* () {
		const service = yield* RyotQLService;
		const response = yield* service.executeForUser(
			user,
			null,
			"plugin",
			{
				...(pages === undefined ? {} : { pages }),
				arguments: argumentsValue,
				source: { kind: "inline", document: stampRyotQLDocument("media", recipe.document) },
			},
			"internal",
		);
		return Result.getOrThrow(recipe.decode(response));
	});

const derivedValueKey = [
	tables.derivedValue.userId,
	tables.derivedValue.kind,
	tables.derivedValue.targetId,
];

const libraryKeys = builtinRelationshipSchemas().find(({ slug }) => slug === "in-media-library")
	?.projection?.keys;

export const storeLibrarySummary = (
	user: MediaUser,
	entityId: string,
	value: { readonly [key: string]: JsonValue },
) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const row = {
			userId: user,
			pluginId: mediaPluginId,
			subjectEntityId: entityId,
			pluginRevisionId: "media-revision",
		};
		const { sortAt, filterKey } = projectionKeyValues(libraryKeys, value);
		const keys = {
			filterKey,
			targetSchemaSlug: "in-media-library",
			sortAt: sortAt === null ? null : DateTime.toDateUtc(DateTime.makeUnsafe(sortAt)),
		};
		yield* session.run((db) =>
			Effect.all([
				db
					.insert(tables.derivedValue)
					.values({ ...row, value: {}, kind: "subject", status: "ready", targetId: entityId })
					.onConflictDoUpdate({ target: derivedValueKey, set: { status: "ready" } }),
				db
					.insert(tables.derivedValue)
					.values({
						...row,
						...keys,
						value,
						kind: "relationship",
						targetId: linkId(user, entityId, "in-media-library"),
					})
					.onConflictDoUpdate({ set: { value, ...keys }, target: derivedValueKey }),
			]),
		);
	});

/**
 * Marks the fold subject `entityId` as a background-lane write leaves it while its fold job is queued,
 * or as a failed job leaves it, keeping its stored summary; a title that never folded gets the row the
 * first such write creates.
 */
export const markLibrarySummary = (
	user: MediaUser,
	entityId: string,
	status: "failed" | "pending",
) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db
				.insert(tables.derivedValue)
				.values({
					status,
					value: {},
					userId: user,
					kind: "subject",
					targetId: entityId,
					pluginId: mediaPluginId,
					subjectEntityId: entityId,
					pluginRevisionId: "media-revision",
				})
				.onConflictDoUpdate({ set: { status }, target: derivedValueKey }),
		);
	});

/** Records an unfinished rebuild of the user's Media folds, or removes it. */
export const recordLibraryRebuild = (user: MediaUser, status: null | "failed" | "pending") =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			status === null
				? db.execute(`delete from derived_rebuild where user_id = '${user}'`)
				: db
						.insert(tables.derivedRebuild)
						.values({ status, userId: user, pluginId: mediaPluginId })
						.onConflictDoUpdate({
							set: { status },
							target: [tables.derivedRebuild.userId, tables.derivedRebuild.pluginId],
						}),
		);
	});

export const foldLibrarySummary = (user: MediaUser, entityId: string, slug: string) =>
	Effect.gen(function* () {
		const [summary] = yield* executeRecipe(
			user,
			librarySummarySourceRecipe({ kind: librarySummaryKind(slug) }),
			{ entityIds: [entityId] },
		);
		const value = summary ? librarySummaryProperties(summary) : { lifecycleState: "untracked" };
		yield* storeLibrarySummary(user, entityId, value);
		return value;
	});

/**
 * Moves the earliest upcoming date-only episode of `parentId` to `days` from today, or the earliest
 * timed one to `airingAt`, without folding, which is how time passing looks to a reader: the
 * summary's stored next release, which the fold took from that episode, moves with it.
 */
export const moveAiring = (
	input: ({ readonly days: number } | { readonly airingAt: Date }) & {
		readonly user: MediaUser;
		readonly parentId: string;
		readonly entityId: string;
	},
) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const timed = "airingAt" in input;
		const at = `'${(timed ? input.airingAt : utcDay(input.days)).toISOString()}'`;
		const target = linkId(input.user, input.parentId, "in-media-library");
		yield* session.run((db) =>
			Effect.all([
				db.execute(
					`update entity set properties = jsonb_set(properties, '{${timed ? "airingAt" : "publishDate"}}', to_jsonb(${at}::text)) where id = '${input.entityId}'`,
				),
				db.execute(
					`update derived_value set value = value || jsonb_build_object('nextRelease', jsonb_build_object('${timed ? "instant" : "date"}', ${at}::text)) where user_id = '${input.user}' and kind = 'relationship' and target_id = '${target}'`,
				),
			]),
		);
	});

/**
 * Stores the `consumption` rollup row the fold returns with each contribution and resolves the days
 * of timed rows in `timeZone`, the user's reporting time zone, as the kernel does.
 */
export const storeConsumptionRollups = (input: {
	readonly userId: string;
	readonly pluginId: string;
	readonly timeZone: TimeZone;
	readonly rows: ReadonlyArray<{
		readonly eventId: string;
		readonly entityId: string;
		readonly subjectEntityId: string;
		readonly entitySchemaSlug: string;
		readonly contribution: typeof ConsumptionContribution.Type;
	}>;
}) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const marks = yield* FoldMarks;
		yield* session.run((db) =>
			db.insert(tables.derivedRollup).values(
				input.rows.map((row) => {
					const slots = foldRollupSlots(
						consumptionRollup,
						consumptionRollupRow(row.contribution, row),
					);
					return {
						userId: input.userId,
						targetId: row.eventId,
						pluginId: input.pluginId,
						rollup: consumptionRollup.slug,
						subjectEntityId: row.subjectEntityId,
						at: slots.at === null ? null : new Date(slots.at),
						day: slots.date === null ? null : new Date(`${slots.date}T00:00:00.000Z`),
						...Object.fromEntries(
							slots.measures.map((value, index) => [`measure${index + 1}`, value]),
						),
						...Object.fromEntries(
							slots.dimensions.map((value, index) => [`dimension${index + 1}`, value]),
						),
					};
				}),
			),
		);
		yield* session.transaction(marks.resolveTimeZone(UserId.make(input.userId), input.timeZone));
	});

/** Changes the user's reporting time zone and resolves their fold times in it, as saving preferences does. */
export const setReportingTimeZone = (user: MediaUser, timeZone: TimeZone) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const marks = yield* FoldMarks;
		yield* session.transaction(
			Effect.andThen(
				session.run((db) =>
					db.execute(
						`update "user" set preferences = preferences || jsonb_build_object('reportingTimeZone', '${timeZone}') where id = '${user}'`,
					),
				),
				marks.resolveTimeZone(UserId.make(user), timeZone),
			),
		);
	});
