import { DbError, unknownToMessage } from "@ryot-io/contract/errors";
import { dueFrom } from "@ryot-io/contract/modules/analytics/calendar";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import {
	FOLD_LIMITS,
	type FoldEventImage,
	type FoldRefresh,
} from "@ryot-io/contract/modules/events/folds";
import {
	identityTupleKey,
	pluginPackageKey,
	type PluginPackageReference,
} from "@ryot-io/contract/modules/plugins/references";
import {
	EntityId,
	EventId,
	PluginId,
	type PluginPackageId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { type SQL, sql } from "drizzle-orm";
import { Array as Arr, Context, DateTime, Duration, Effect, Layer, Schema } from "effect";

import {
	type CatalogFold,
	DefinitionCatalog,
	foldOwnedRows,
	foldOwnerPluginId,
	type UserCatalog,
} from "#modules/definitions/catalog";
import { publishDerivedDataUpdated } from "#modules/live-updates/publish";
import { INSERT_BATCH_ROWS, insertRows } from "#platform/db/insert-many";
import { DatabaseSession } from "#platform/db/session";
import { writeState, type WriteTransaction } from "#platform/db/write-transaction";
import { JobQueue, LANE_PRIORITY, makeJobKind } from "#platform/jobs/queue";
import { derivedValue } from "#schema/tables/derived-values";

/** An event as it was before the transaction first changed it, with the fields that route it to a subject. */
export type FoldEventRow = FoldSource & FoldEventImage;

export type QueuedFold = FoldSubject & { readonly pluginId: PluginId };

export type FoldSubject = { readonly userId: UserId; readonly entityId: EntityId };

export type ResolvedFold = { readonly subject: FoldSubject; readonly declaration: FoldDeclaration };

/** One changed event: its image before the transaction first changed it, null for a create, and where it is now, null once deleted. */
type FoldMark = {
	readonly userId: string;
	readonly eventId: string;
	readonly after: null | FoldSource;
	readonly before: null | FoldEventRow;
};

type ChangedEntity = {
	readonly id: EntityId;
	readonly entitySchemaSlug: string;
	readonly properties: ReadonlyArray<string>;
	readonly entitySchemaPluginId: null | string;
};

type PendingFolds = {
	readonly refolds: Array<FoldSubject>;
	readonly replays: Array<FoldSubject>;
	readonly events: Map<string, FoldMark>;
	readonly contents: Array<{ readonly subject: FoldSubject; readonly entity: ChangedEntity }>;
};

const pendingFolds = writeState((): PendingFolds => ({
	refolds: [],
	replays: [],
	contents: [],
	events: new Map(),
}));

/** Records changed events; an event changed again keeps its first image before the change. */
const markEvents = (transaction: WriteTransaction, marks: ReadonlyArray<FoldMark>) =>
	Effect.sync(() => {
		const { events } = pendingFolds(transaction);
		for (const value of marks) {
			const existing = events.get(value.eventId);
			events.set(value.eventId, existing ? { ...existing, after: value.after } : value);
		}
	});

const markSubjects = (transaction: WriteTransaction, subjects: ReadonlyArray<FoldSubject>) =>
	Effect.sync(() => {
		pendingFolds(transaction).replays.push(...subjects);
	});

/** Marks subjects to fold with whatever else changed, such as the sources of changed relationships. */
const markRefolds = (transaction: WriteTransaction, subjects: ReadonlyArray<FoldSubject>) =>
	Effect.sync(() => {
		pendingFolds(transaction).refolds.push(...subjects);
	});

const markRelationshipSources = (
	transaction: WriteTransaction,
	rows: ReadonlyArray<{ readonly userId: null | string; readonly sourceEntityId: string }>,
) =>
	markRefolds(
		transaction,
		rows.flatMap((row) =>
			row.userId === null
				? []
				: [{ userId: UserId.make(row.userId), entityId: EntityId.make(row.sourceEntityId) }],
		),
	);

export type KnownFolds = ReadonlyMap<string, ReadonlyArray<FoldDeclaration>>;

export type FoldDeclaration = CatalogFold & {
	readonly entityId: EntityId;
	readonly pluginId: PluginId;
};

/**
 * Whether the fold's plugin declares its subject's schema. Only such a fold runs right after the
 * write that queued it, and only it may write more than its subject's value and rollup rows.
 */
export const ownsSubject = (declaration: FoldDeclaration) =>
	declaration.subject.owner.kind === "self";

export type FoldSource = {
	readonly userId: string;
	readonly entityId: string;
	readonly eventSchemaSlug: string;
	readonly eventSchemaPluginId: null | string;
	readonly sessionEntityId?: null | string | undefined;
};

type QueuedSubject = ResolvedFold & {
	replay: boolean;
	readonly changes: Map<string, null | FoldEventImage>;
};

export const FoldJob = makeJobKind("fold", {
	maxAttempts: 8,
	backoff: Duration.seconds(1),
	payload: Schema.Struct({
		userId: UserId,
		pluginId: PluginId,
		entityIds: Schema.Array(EntityId).check(
			Schema.isMinLength(1),
			Schema.isMaxLength(FOLD_LIMITS.runSubjects),
		),
	}),
});

const EAGER_FOLD_GRACE = Duration.seconds(10);

/**
 * When a subject refolds on its own: `at`, and the date it was resolved from, kept so that a change of
 * time zone resolves it again. A date refreshes at the start of its day in the user's reporting time
 * zone, as a signal schedule's date comes due.
 */
export const refreshTime = (refresh: undefined | FoldRefresh, timeZone: TimeZone) => {
	if (refresh === undefined) {
		return { on: null, at: null };
	}
	return "date" in refresh
		? {
				on: refresh.date,
				at: dueFrom({
					timeZone,
					delayDays: null,
					precision: "date",
					dueAt: refresh.date,
				}).toISOString(),
			}
		: { on: null, at: refresh.instant };
};

/** The reporting day of instant `at` in `timeZone`, at UTC midnight as RyotQL compares dates. */
export const rollupDaySql = (at: SQL, timeZone: TimeZone) =>
	sql`((${at} at time zone ${timeZone})::date::timestamp at time zone 'UTC')`;

export const FoldRebuildJob = makeJobKind("fold-rebuild", {
	maxAttempts: 3,
	payload: Schema.Struct({ userId: UserId, pluginId: PluginId }),
});

export const FoldRevisionReplayJob = makeJobKind("fold-revision-replay", {
	maxAttempts: 3,
	payload: Schema.Struct({ pluginId: PluginId }),
});

const foldJobKey = ({ subject, declaration }: ResolvedFold) =>
	`${subject.userId}:${declaration.pluginId}:${subject.entityId}`;

type Rebuild = { readonly userId: UserId; readonly pluginId: PluginId };

const rebuildKey = (rebuild: Rebuild) => `${rebuild.userId}:${rebuild.pluginId}`;

const rebuildsSql = (rebuilds: ReadonlyArray<Rebuild>) =>
	sql`(select distinct r."userId", r."pluginId" from jsonb_to_recordset(${JSON.stringify(
		rebuilds,
	)}::jsonb) as r("userId" text, "pluginId" text))`;

/** Subjects of one fold for one user share a run. */
export const foldRunKey = ({ subject, declaration }: ResolvedFold) =>
	`${subject.userId}:${declaration.pluginId}:${declaration.scriptSlug}`;

export const foldValuesSql = (values: ReadonlyArray<string>) =>
	sql`select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb)`;

const isoSql = (column: string) =>
	sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

/** Reads fold images of the events `where` selects, with `v` the event and `e` its entity. */
export const readFoldEvents = (session: DatabaseSession["Service"], where: SQL) =>
	session
		.run((db) =>
			db.execute<{
				id: string;
				userId: string;
				revision: number;
				entityId: string;
				orderKey: string;
				occurredAt: string;
				orderCreatedAt: string;
				eventSchemaSlug: string;
				entitySchemaSlug: string;
				sessionEntityId: null | string;
				eventSchemaPluginId: null | string;
				properties: Record<string, JsonValue>;
			}>(
				sql`select v.id, v.user_id as "userId", v.revision, v.entity_id as "entityId",
					coalesce(v.order_key, v.id) as "orderKey", ${isoSql("v.occurred_at")} as "occurredAt",
					${isoSql("coalesce(v.order_created_at, v.created_at)")} as "orderCreatedAt",
					v.event_schema_slug as "eventSchemaSlug", e.entity_schema_slug as "entitySchemaSlug",
					v.session_entity_id as "sessionEntityId", v.event_schema_plugin_id as "eventSchemaPluginId",
					v.properties
				from event v join entity e on e.id = v.entity_id
				where ${where}
				order by v.id`,
				"objects",
			),
		)
		.pipe(
			Effect.map((rows) =>
				rows.map((row): FoldEventRow => ({
					...row,
					id: EventId.make(row.id),
					entityId: EntityId.make(row.entityId),
					sessionEntityId: row.sessionEntityId === null ? null : EntityId.make(row.sessionEntityId),
				})),
			),
		);

export const foldImage = ({
	userId: _userId,
	eventSchemaPluginId: _pluginId,
	...image
}: FoldEventRow): FoldEventImage => image;

const folds = (declaration: FoldDeclaration, source: FoldSource) =>
	declaration.events.some(
		({ owner, eventSchemaSlug }) =>
			eventSchemaSlug === source.eventSchemaSlug &&
			foldOwnerPluginId(declaration, owner) === source.eventSchemaPluginId,
	);

const readsChange = (declaration: FoldDeclaration, entity: ChangedEntity) =>
	declaration.entityProperties.some(
		(read) =>
			read.entitySchemaSlug === entity.entitySchemaSlug &&
			foldOwnerPluginId(declaration, read.owner) === entity.entitySchemaPluginId &&
			read.properties.some((property) => entity.properties.includes(property)),
	);

export const sourceEntities = (source: FoldSource) =>
	source.sessionEntityId ? [source.entityId, source.sessionEntityId] : [source.entityId];

export const foldRuns = (fold: CatalogFold) => fold.isEffective && fold.unresolved === null;

const EMPTY_FOLD_SIGNATURE = { folds: [], relationships: [] };

/**
 * What decides a user's plugin's fold outputs: each fold it can run with its declaration, script hash,
 * the definitions of the event schemas it folds and of the entity properties it reads, whatever their
 * owner, and its projected relationship schemas. Only its own event schemas' projections count, since
 * only those are its outputs. A fold that does not run, dormant or of a hidden plugin, is left out, so
 * its dependency coming back or its plugin being shown changes the signature again.
 */
const foldSignature = (
	catalog: UserCatalog,
	pluginId: string,
	scriptHashes: ReadonlyMap<string, string>,
) => ({
	relationships: catalog.relationshipSchemas
		.filter((row) => row.pluginId === pluginId && row.projection !== null)
		.map((row) => [row.slug, row.propertiesSchema, row.projection]),
	folds: catalog.folds
		.filter((fold) => fold.pluginId === pluginId && foldRuns(fold))
		.map((fold) => {
			const { events, subject, rollups, scriptSlug, entityProperties } = fold;
			return {
				declaration: { events, subject, rollups, scriptSlug, entityProperties },
				scriptHash: scriptHashes.get(identityTupleKey(fold.pluginRevisionId, scriptSlug)) ?? null,
				properties: entityProperties.map(({ owner, properties, entitySchemaSlug }) =>
					foldOwnedRows(fold, catalog.entitySchemas, owner, entitySchemaSlug).map(
						({ propertiesSchema }) =>
							properties.map((property) => propertiesSchema.fields[property] ?? null),
					),
				),
				events: events.map(({ owner, eventSchemaSlug }) =>
					foldOwnedRows(fold, catalog.eventSchemas, owner, eventSchemaSlug).map((row) =>
						owner.kind === "self"
							? [row.entitySchemaSlug, row.propertiesSchema, row.projection]
							: [row.entitySchemaSlug, row.propertiesSchema],
					),
				),
			};
		}),
});

const foldNamesPackage = (fold: CatalogFold, reference: PluginPackageReference) =>
	[fold.subject, ...fold.events, ...fold.entityProperties].some(
		({ owner }) =>
			owner.kind === "package" && pluginPackageKey(owner) === pluginPackageKey(reference),
	);

export const foldSubjectsOf = (source: FoldSource, known: KnownFolds) => {
	const sessions = (source.sessionEntityId ? (known.get(source.sessionEntityId) ?? []) : []).filter(
		(declaration) => folds(declaration, source),
	);
	return [
		...sessions,
		...(known.get(source.entityId) ?? []).filter(
			(declaration) =>
				folds(declaration, source) &&
				!sessions.some(({ pluginId }) => pluginId === declaration.pluginId),
		),
	];
};

export const foldSubjectOf = (source: FoldSource, known: KnownFolds, pluginId: PluginId) =>
	foldSubjectsOf(source, known).find((declaration) => declaration.pluginId === pluginId);

/** Collects the subjects a transaction's writes change, or queues their folds when nothing collects them. */
export class FoldMarks extends Context.Service<FoldMarks>()(
	"@ryot-io/kernel-backend/modules/derived-values/marks/FoldMarks",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const catalog = yield* DefinitionCatalog;
			const jobs = yield* JobQueue.make;
			const publishUpdated = (userId: UserId) =>
				publishDerivedDataUpdated(userId).pipe(Effect.provideService(DatabaseSession, session));
			const requireTransaction = session.requireTransaction.pipe(
				Effect.mapError(() => new DbError({ message: "Folds require an active transaction" })),
			);
			const declarations = Effect.fn("FoldMarks.declarations")(function* (
				userId: UserId,
				entityIds: ReadonlyArray<string>,
				transaction?: WriteTransaction,
			) {
				const ids = [...new Set(entityIds)].sort();
				if (ids.length === 0) {
					return new Map<string, ReadonlyArray<FoldDeclaration>>();
				}
				const entities = yield* session.run((db) =>
					db.execute<{ id: string; entitySchemaSlug: string; entitySchemaPluginId: null | string }>(
						sql`select e.id, e.entity_schema_slug as "entitySchemaSlug",
							e.entity_schema_plugin_id as "entitySchemaPluginId"
						from entity e
						where e.id in (${foldValuesSql(ids)})`,
						"objects",
					),
				);
				const declared =
					entities.length > 0
						? (yield* catalog.forUser(userId, transaction)).folds.filter(foldRuns)
						: [];
				const known: KnownFolds = new Map(
					entities.flatMap((entity) => {
						const subjectFolds = declared
							.filter(
								(fold) =>
									fold.subject.entitySchemaSlug === entity.entitySchemaSlug &&
									foldOwnerPluginId(fold, fold.subject.owner) === entity.entitySchemaPluginId,
							)
							.map((fold): FoldDeclaration =>
								Object.assign({}, fold, {
									entityId: EntityId.make(entity.id),
									pluginId: PluginId.make(fold.pluginId),
								}),
							);
						return subjectFolds.length > 0 ? [[entity.id, subjectFolds] as const] : [];
					}),
				);
				return known;
			});

			const route = Effect.fn("FoldMarks.route")(function* (
				input: {
					readonly sources: ReadonlyArray<FoldSource>;
					readonly subjects: ReadonlyArray<FoldSubject>;
				},
				transaction?: WriteTransaction,
			) {
				const subjects = new Map<string, ResolvedFold>();
				const users = new Set([
					...input.sources.map((source) => source.userId),
					...input.subjects.map((subject) => subject.userId),
				]);
				for (const user of [...users].sort()) {
					const userId = UserId.make(user);
					const sources = input.sources.filter((source) => source.userId === user);
					const explicit = input.subjects.filter((subject) => subject.userId === user);
					const known = yield* declarations(
						userId,
						[...sources.flatMap(sourceEntities), ...explicit.map((subject) => subject.entityId)],
						transaction,
					);
					const add = (matched: ReadonlyArray<FoldDeclaration>) => {
						for (const declaration of matched) {
							const resolved = { declaration, subject: { userId, entityId: declaration.entityId } };
							subjects.set(foldJobKey(resolved), resolved);
						}
					};
					for (const source of sources) {
						add(foldSubjectsOf(source, known));
					}
					for (const subject of explicit) {
						add(known.get(subject.entityId) ?? []);
					}
				}
				return [...subjects.entries()]
					.sort(([left], [right]) => compareCodeUnits(left, right))
					.map(([, value]) => value);
			});

			/**
			 * Marks subjects pending, after their last fold or for a full replay, and records each changed
			 * event's first image before the change unless the subject replays anyway; a later write keeps
			 * that image and bumps the change's version. A subject without a row has never folded, so it
			 * replays.
			 */
			const pend = Effect.fn("FoldMarks.pend")(function* (subjects: ReadonlyArray<QueuedSubject>) {
				if (subjects.length === 0) {
					return;
				}
				const changes = subjects.flatMap(({ subject, declaration, changes: events }) =>
					[...events].map(([eventId, before]) => ({
						before,
						eventId,
						userId: subject.userId,
						entityId: subject.entityId,
						pluginId: declaration.pluginId,
					})),
				);
				yield* session.run((db) =>
					db.execute(sql`
						with input as (
							select * from jsonb_to_recordset(${JSON.stringify(
								subjects.map(({ replay, subject, declaration }) => ({
									replay,
									userId: subject.userId,
									entityId: subject.entityId,
									pluginId: declaration.pluginId,
								})),
							)}::jsonb) as s("userId" text, "entityId" text, "pluginId" text, replay boolean)
						), subjects as (
							insert into derived_value as v
								(user_id, kind, target_id, subject_entity_id, plugin_id, value, status, replay)
							select s."userId", 'subject', s."entityId", s."entityId", s."pluginId", 'null'::jsonb, 'pending', true
							from input s
							order by 1, 5, 3
							on conflict (user_id, plugin_id, kind, target_id) do update set status = 'pending',
								revision = v.revision + 1,
								replay = v.replay or (select s.replay from input s
									where s."userId" = excluded.user_id and s."pluginId" = excluded.plugin_id
										and s."entityId" = excluded.target_id)
							returning v.user_id, v.plugin_id, v.target_id, v.replay
						)
						insert into derived_change (user_id, plugin_id, subject_entity_id, event_id, before)
						select c."userId", c."pluginId", c."entityId", c."eventId", c.before
						from jsonb_to_recordset(${JSON.stringify(changes)}::jsonb)
							as c("userId" text, "pluginId" text, "entityId" text, "eventId" text, before jsonb)
						join subjects s on s.user_id = c."userId" and s.plugin_id = c."pluginId"
							and s.target_id = c."entityId" and not s.replay
						order by 3, 1, 2, 4
						on conflict (subject_entity_id, user_id, plugin_id, event_id)
							do update set version = derived_change.version + 1
					`),
				);
			});

			/**
			 * Queues fold jobs of up to `size` subjects of one fold, to run in `lane` and no earlier than
			 * `runAt`.
			 */
			const enqueue = Effect.fn("FoldMarks.enqueue")(function* (
				resolved: ReadonlyArray<ResolvedFold>,
				options: { readonly runAt?: Date; readonly size?: number; readonly lane: ExecutionLane },
			) {
				let queued = 0;
				for (const payload of Object.values(Arr.groupBy(resolved, foldRunKey)).flatMap((entries) =>
					Arr.chunksOf(
						entries.map(({ subject }) => subject.entityId),
						options.size ?? FOLD_LIMITS.runSubjects,
					).map((entityIds) => ({
						entityIds,
						userId: entries[0].subject.userId,
						pluginId: entries[0].declaration.pluginId,
					})),
				)) {
					const inserted = yield* jobs
						.enqueue(FoldJob, payload, {
							userId: payload.userId,
							priority: LANE_PRIORITY[options.lane],
							key: `${payload.userId}:${payload.pluginId}:${payload.entityIds.join(",")}`,
							...(options.runAt === undefined ? {} : { runAt: options.runAt }),
						})
						.pipe(Effect.mapError((error) => new DbError({ message: unknownToMessage(error) })));
					queued += inserted ? payload.entityIds.length : 0;
				}
				return queued;
			});

			const queueResolved = Effect.fn("FoldMarks.queueResolved")(function* (
				resolved: ReadonlyArray<ResolvedFold>,
			) {
				yield* pend(resolved.map((entry) => ({ ...entry, replay: true, changes: new Map() })));
				return yield* enqueue(resolved, { lane: "background" });
			});

			/**
			 * Queues the plugin's folds of the entities with no change, for one user or for every user who
			 * has folded them.
			 */
			const request = Effect.fn("FoldMarks.request")(function* (
				input: {
					readonly pluginId: PluginId;
					readonly lane: ExecutionLane;
					readonly userId: null | UserId;
					readonly entityIds: ReadonlyArray<EntityId>;
				},
				transaction: WriteTransaction,
			) {
				yield* requireTransaction;
				const users =
					input.userId === null
						? (yield* session.run((db) =>
								db.execute<{ userId: string }>(
									sql`select distinct user_id as "userId" from derived_value
									where subject_entity_id in (${foldValuesSql(input.entityIds)})
										and plugin_id = ${input.pluginId} and kind = 'subject'`,
									"objects",
								),
							)).map((row) => UserId.make(row.userId))
						: [input.userId];
				const resolved = (yield* route(
					{
						sources: [],
						subjects: users.flatMap((userId) =>
							input.entityIds.map((entityId) => ({ userId, entityId })),
						),
					},
					transaction,
				)).filter(({ declaration }) => declaration.pluginId === input.pluginId);
				yield* pend(resolved.map((entry) => ({ ...entry, replay: false, changes: new Map() })));
				return yield* enqueue(resolved, { lane: input.lane });
			});

			/**
			 * Queues a fold with no change of each subject whose refresh time has passed, earliest first and
			 * at most `limit`, ahead of the backlog. Queuing a refresh clears it, and the fold sets the
			 * next one; a subject whose fold then fails keeps its value until a write folds it again.
			 */
			const queueRefreshes = Effect.fn("FoldMarks.queueRefreshes")(function* (limit: number) {
				yield* requireTransaction;
				const now = DateTime.formatIso(yield* DateTime.now);
				const due = yield* session.run((db) =>
					db.execute<{ userId: string; pluginId: string; entityId: string }>(
						sql`with due as (
							select user_id, plugin_id, kind, target_id from derived_value
							where refresh_at <= ${now}::timestamptz
							order by refresh_at limit ${limit}
							for update skip locked
						)
						update derived_value v set refresh_at = null, refresh_on = null
						from due where v.user_id = due.user_id and v.plugin_id = due.plugin_id
							and v.kind = due.kind and v.target_id = due.target_id
						returning v.user_id as "userId", v.plugin_id as "pluginId", v.target_id as "entityId"`,
						"objects",
					),
				);
				const dueKeys = new Set(due.map((row) => `${row.userId}:${row.pluginId}:${row.entityId}`));
				const resolved = (yield* route({
					sources: [],
					subjects: due.map((row) => ({
						userId: UserId.make(row.userId),
						entityId: EntityId.make(row.entityId),
					})),
				})).filter((entry) => dueKeys.has(foldJobKey(entry)));
				yield* pend(resolved.map((entry) => ({ ...entry, replay: false, changes: new Map() })));
				yield* enqueue(resolved, { lane: "requested" });
				return resolved.length;
			});

			/**
			 * Resolves the user's times that depend on the reporting time zone in `timeZone`: refreshes
			 * due at the start of a date and the days of timed rollup rows. The caller has locked the user.
			 */
			const resolveTimeZone = Effect.fn("FoldMarks.resolveTimeZone")(function* (
				userId: UserId,
				timeZone: TimeZone,
			) {
				yield* requireTransaction;
				const dates = yield* session.run((db) =>
					db.execute<{ date: string }>(
						sql`select distinct refresh_on::text as date from derived_value
						where user_id = ${userId} and refresh_on is not null`,
						"objects",
					),
				);
				if (dates.length > 0) {
					yield* session.run((db) =>
						db.execute(sql`update derived_value v set refresh_at = r.at
							from jsonb_to_recordset(${JSON.stringify(
								dates.map(({ date }) => ({ date, at: refreshTime({ date }, timeZone).at })),
							)}::jsonb) as r(date date, at timestamptz)
							where v.user_id = ${userId} and v.refresh_on = r.date`),
					);
				}
				const day = rollupDaySql(sql`at`, timeZone);
				const moved = yield* session.run((db) =>
					db.execute<{ moved: number }>(
						sql`with moved as (update derived_rollup set day = ${day}
							where user_id = ${userId} and at is not null and day is distinct from ${day}
							returning 1)
						select count(*)::integer as moved from moved`,
						"objects",
					),
				);
				if ((moved[0]?.moved ?? 0) > 0) {
					yield* publishUpdated(userId);
				}
			});

			/**
			 * Queues what a transaction's writes left to fold as fold jobs: each changed event joins the
			 * change lists of the subjects it left and those it entered. An `eager` writer folds the
			 * subjects of folds that own them itself after the commit, so their jobs wait to take over, and
			 * returns them; other folds run only as their jobs, which wait for nothing.
			 */
			const queuePending = Effect.fn("FoldMarks.queuePending")(function* (
				transaction: WriteTransaction,
				{ lane, eager }: { readonly eager: boolean; readonly lane: ExecutionLane },
			) {
				const pending = pendingFolds(transaction);
				const marks = [...pending.events.values()];
				pending.events.clear();
				const replays = pending.replays.splice(0);
				const refolds = pending.refolds.splice(0);
				const contents = pending.contents.splice(0);
				const subjects = new Map<string, QueuedSubject>();
				const users = new Set([
					...marks.map((mark) => mark.userId),
					...replays.map((subject) => subject.userId),
					...refolds.map((subject) => subject.userId),
					...contents.map(({ subject }) => subject.userId),
				]);
				for (const user of [...users].sort()) {
					const userId = UserId.make(user);
					const changed = marks.filter((mark) => mark.userId === user);
					const replayed = replays.filter((subject) => subject.userId === user);
					const refolded = refolds.filter((subject) => subject.userId === user);
					const contented = contents.filter(({ subject }) => subject.userId === user);
					const known = yield* declarations(
						userId,
						[
							...changed.flatMap((mark) =>
								[mark.before, mark.after].flatMap((source) =>
									source ? sourceEntities(source) : [],
								),
							),
							...replayed.map((subject) => subject.entityId),
							...refolded.map((subject) => subject.entityId),
							...contented.map(({ subject }) => subject.entityId),
						],
						transaction,
					);
					const queued = (declaration: FoldDeclaration) => {
						const created: QueuedSubject = {
							declaration,
							replay: false,
							changes: new Map(),
							subject: { userId, entityId: declaration.entityId },
						};
						const key = foldJobKey(created);
						const existing = subjects.get(key);
						if (existing) {
							return existing;
						}
						subjects.set(key, created);
						return created;
					};
					for (const mark of changed) {
						const from = mark.before ? foldSubjectsOf(mark.before, known) : [];
						const to = mark.after ? foldSubjectsOf(mark.after, known) : [];
						for (const declaration of from) {
							if (mark.before) {
								queued(declaration).changes.set(mark.eventId, foldImage(mark.before));
							}
						}
						for (const declaration of to) {
							if (
								!from.some(
									({ pluginId, entityId }) =>
										pluginId === declaration.pluginId && entityId === declaration.entityId,
								)
							) {
								queued(declaration).changes.set(mark.eventId, null);
							}
						}
					}
					for (const subject of replayed) {
						for (const declaration of known.get(subject.entityId) ?? []) {
							queued(declaration).replay = true;
						}
					}
					for (const subject of refolded) {
						for (const declaration of known.get(subject.entityId) ?? []) {
							queued(declaration);
						}
					}
					for (const { entity, subject } of contented) {
						for (const declaration of known.get(subject.entityId) ?? []) {
							if (readsChange(declaration, entity)) {
								queued(declaration).replay = true;
							}
						}
					}
				}
				const queued = [...subjects.entries()]
					.sort(([left], [right]) => compareCodeUnits(left, right))
					.map(([, value]) => value);
				const folded = eager ? queued.filter(({ declaration }) => ownsSubject(declaration)) : [];
				yield* pend(queued);
				yield* enqueue(folded, {
					lane,
					runAt: DateTime.toDate(DateTime.addDuration(yield* DateTime.now, EAGER_FOLD_GRACE)),
				});
				yield* enqueue(
					queued.filter((entry) => !folded.includes(entry)),
					{ lane },
				);
				return folded.map(
					({ declaration: { pluginId }, subject: { userId, entityId } }): QueuedFold => ({
						userId,
						entityId,
						pluginId,
					}),
				);
			});

			/**
			 * Replays the folded subjects that may read the entity, itself and the subjects its events may
			 * belong to, the entities and sessions they share, whose folds read a property the change
			 * changed.
			 */
			const entityChanged = Effect.fn("FoldMarks.entityChanged")(function* (
				transaction: WriteTransaction,
				entity: ChangedEntity,
			) {
				if (entity.properties.length === 0) {
					return;
				}
				const entityId = entity.id;
				const rows = yield* session.run((db) =>
					db.execute<{ userId: string; entityId: string }>(
						sql`select distinct v.user_id as "userId", v.subject_entity_id as "entityId"
						from derived_value v
						where v.kind = 'subject' and v.subject_entity_id = ${entityId}
						union
						select distinct v.user_id, v.subject_entity_id
						from event e join derived_value v on v.subject_entity_id in (e.entity_id, e.session_entity_id)
							and v.user_id = e.user_id and v.kind = 'subject'
						where e.entity_id = ${entityId} or e.session_entity_id = ${entityId}`,
						"objects",
					),
				);
				pendingFolds(transaction).contents.push(
					...rows.map((row) => ({
						entity,
						subject: { userId: UserId.make(row.userId), entityId: EntityId.make(row.entityId) },
					})),
				);
			});

			const insertMany = Effect.fn("FoldMarks.insertMany")(function* (
				rows: ReadonlyArray<typeof derivedValue.$inferInsert>,
			) {
				yield* requireTransaction;
				yield* Effect.forEach(
					Arr.chunksOf(rows, INSERT_BATCH_ROWS),
					(chunk) => session.run((db) => insertRows(db, derivedValue, chunk)),
					{ discard: true },
				);
			});

			/** Hands each source subject's value to its destination's next fold, which marks the destination. */
			const absorb = Effect.fn("FoldMarks.absorb")(function* (
				transaction: WriteTransaction,
				input: {
					readonly userId: UserId;
					readonly ids: ReadonlyMap<string, string>;
					readonly references: ReadonlyArray<{ readonly from: EntityId; readonly into: EntityId }>;
				},
			) {
				yield* requireTransaction;
				const ids = Object.fromEntries(input.ids);
				for (const { from, into } of input.references) {
					yield* session.run((db) =>
						db.execute(sql`
							insert into derived_value (user_id, kind, target_id, subject_entity_id, plugin_id, value)
							select user_id, 'absorbed', target_id, ${into}, plugin_id,
								jsonb_build_object('value', value, 'ids', ${JSON.stringify(ids)}::jsonb)
							from derived_value
							where user_id = ${input.userId} and kind = 'subject' and subject_entity_id = ${from}
							on conflict (user_id, plugin_id, kind, target_id) do update set value = excluded.value,
								subject_entity_id = excluded.subject_entity_id
						`),
					);
				}
				yield* markSubjects(
					transaction,
					input.references.map(({ into }) => ({ entityId: into, userId: input.userId })),
				);
			});

			/**
			 * Records the user's fold signatures of the plugins and returns those that changed; a plugin
			 * without a recorded signature had nothing that folds.
			 */
			const recordSignatures = Effect.fn("FoldMarks.recordSignatures")(function* (
				userCatalog: UserCatalog,
				pluginIds: ReadonlyArray<PluginId>,
			) {
				if (pluginIds.length === 0) {
					return [];
				}
				const scripts = userCatalog.folds.flatMap((fold) =>
					foldRuns(fold) && pluginIds.includes(PluginId.make(fold.pluginId))
						? [{ slug: fold.scriptSlug, revisionId: fold.pluginRevisionId }]
						: [],
				);
				const hashes =
					scripts.length > 0
						? yield* session.run((db) =>
								db.execute<{ slug: string; revisionId: string; contentHash: string }>(
									sql`select s.slug, s.plugin_revision_id as "revisionId", s.content_hash as "contentHash"
									from sandbox_script s join jsonb_to_recordset(${JSON.stringify(scripts)}::jsonb)
										as f(slug text, "revisionId" text)
										on s.plugin_revision_id = f."revisionId" and s.slug = f.slug`,
									"objects",
								),
							)
						: [];
				const scriptHashes = new Map(
					hashes.map((row) => [identityTupleKey(row.revisionId, row.slug), row.contentHash]),
				);
				const changed = yield* session.run((db) =>
					db.execute<{ pluginId: string }>(
						sql`with computed as (
							select * from jsonb_to_recordset(${JSON.stringify(
								pluginIds.map((pluginId) => ({
									pluginId,
									signature: foldSignature(userCatalog, pluginId, scriptHashes),
								})),
							)}::jsonb) as c("pluginId" text, signature jsonb)
						), recorded as (
							insert into derived_fold_signature as d (user_id, plugin_id, signature)
							select ${userCatalog.userId}, c."pluginId", c.signature from computed c order by 2
							on conflict (user_id, plugin_id) do update set signature = excluded.signature
							where d.signature is distinct from excluded.signature
						)
						select c."pluginId" from computed c
						left join derived_fold_signature d on d.user_id = ${userCatalog.userId} and d.plugin_id = c."pluginId"
						where coalesce(d.signature, ${JSON.stringify(EMPTY_FOLD_SIGNATURE)}::jsonb) is distinct from c.signature
						order by 1`,
						"objects",
					),
				);
				return changed.map(({ pluginId }) => PluginId.make(pluginId));
			});

			/**
			 * Starts rebuilds of plugins' folds for users: their subjects replay and read as pending until
			 * they fold again, and each rebuild is recorded until it has queued every subject it discovers.
			 * The subjects' entities are locked before their rows, each in ID order, as writers lock them.
			 */
			const startRebuilds = Effect.fn("FoldMarks.startRebuilds")(function* (
				rebuilds: ReadonlyArray<Rebuild>,
			) {
				if (rebuilds.length === 0) {
					return;
				}
				const input = rebuildsSql(rebuilds);
				yield* session.run((db) =>
					db.execute(sql`select 1 from entity where id in (
						select d.subject_entity_id from derived_value d
						join ${input} r on d.user_id = r."userId" and d.plugin_id = r."pluginId"
						where d.kind = 'subject'
					) order by id for no key update`),
				);
				yield* session.run((db) =>
					db.execute(sql`update derived_value v set status = 'pending', replay = true,
						revision = v.revision + 1
					from (select d.user_id, d.plugin_id, d.kind, d.target_id from derived_value d
						join ${input} r on d.user_id = r."userId" and d.plugin_id = r."pluginId"
						where d.kind = 'subject'
						order by d.user_id, d.plugin_id, d.target_id for update of d) s
					where v.user_id = s.user_id and v.plugin_id = s.plugin_id and v.kind = s.kind
						and v.target_id = s.target_id`),
				);
				yield* session.run((db) =>
					db.execute(sql`insert into derived_rebuild (user_id, plugin_id, status)
						select r."userId", r."pluginId", 'pending' from ${input} r order by 1, 2
						on conflict (user_id, plugin_id)
						do update set status = 'pending', revision = derived_rebuild.revision + 1`),
				);
				for (const rebuild of rebuilds) {
					yield* jobs.enqueue(FoldRebuildJob, rebuild, {
						userId: rebuild.userId,
						key: rebuildKey(rebuild),
					});
				}
				for (const userId of new Set(rebuilds.map((rebuild) => rebuild.userId))) {
					yield* publishUpdated(userId);
				}
			});

			const queueRebuilds = Effect.fn("FoldMarks.queueRebuilds")(function* (
				rebuilds: ReadonlyArray<Rebuild>,
			) {
				yield* requireTransaction;
				for (const [userId, pluginIds] of Object.entries(
					Arr.groupBy(rebuilds, (rebuild) => rebuild.userId),
				)) {
					yield* recordSignatures(
						yield* catalog.forUser(userId),
						pluginIds.map((rebuild) => rebuild.pluginId),
					);
				}
				yield* startRebuilds(rebuilds);
			});

			/**
			 * Marks failed each recorded rebuild whose job, other than `runningJobId`, is neither queued nor
			 * running: its last attempt failed, or the backend stopped during it.
			 */
			const failRebuilds = Effect.fn("FoldMarks.failRebuilds")(function* (
				runningJobId: null | string,
			) {
				yield* requireTransaction;
				const failed = yield* session.run((db) =>
					db.execute<{ userId: string }>(
						sql`update derived_rebuild b set status = 'failed'
						where b.status = 'pending' and not exists (select 1 from job j
							where j.kind = ${FoldRebuildJob.name} and j.key = b.user_id || ':' || b.plugin_id
								and j.status in ('queued', 'running') and j.id is distinct from ${runningJobId})
						returning b.user_id as "userId"`,
						"objects",
					),
				);
				for (const userId of new Set(failed.map((row) => row.userId))) {
					yield* publishUpdated(UserId.make(userId));
				}
			});

			const queueUserRebuilds = Effect.fn("FoldMarks.queueUserRebuilds")(function* (
				userId: UserId,
			) {
				yield* requireTransaction;
				const pluginIds = new Set(
					(yield* catalog.forUser(userId)).folds.flatMap(({ pluginId, isEffective }) =>
						isEffective ? [pluginId] : [],
					),
				);
				yield* queueRebuilds(
					[...pluginIds].sort().map((id) => ({ userId, pluginId: PluginId.make(id) })),
				);
			});

			/**
			 * Rebuilds the user's folds of the plugin and of the plugins whose folds name its schemas when
			 * their fold signature differs from the recorded one, recording it. A fold a missing dependency
			 * or schema leaves dormant drops out of the signature, so its rebuild deletes its outputs and
			 * the dependency's return replays it. A disabled user's folds cannot run, so the check skips
			 * one; enabling the user rebuilds them.
			 */
			const queueRevisionReplay = Effect.fn("FoldMarks.queueRevisionReplay")(function* (input: {
				readonly userId: UserId;
				readonly pluginId: PluginId;
			}) {
				yield* requireTransaction;
				const userCatalog = yield* catalog.forUser(input.userId);
				if (userCatalog.plugins.some(({ isAccountDisabled }) => isAccountDisabled)) {
					return;
				}
				const [plugin] = yield* session.run((db) =>
					db.execute<{ isSystem: boolean; packageId: PluginPackageId }>(
						sql`select package_id as "packageId", owner_user_id is null as "isSystem"
						from plugin where id = ${input.pluginId}`,
						"objects",
					),
				);
				if (!plugin) {
					return;
				}
				const reference: PluginPackageReference = {
					packageId: plugin.packageId,
					scope: plugin.isSystem ? "system" : "user",
				};
				const checked = new Set([
					...userCatalog.plugins.flatMap(({ pluginId }) =>
						pluginId === input.pluginId ? [pluginId] : [],
					),
					...userCatalog.folds.flatMap((fold) =>
						foldNamesPackage(fold, reference) ? [fold.pluginId] : [],
					),
				]);
				const changed = yield* recordSignatures(
					userCatalog,
					[...checked].sort().map((pluginId) => PluginId.make(pluginId)),
				);
				yield* startRebuilds(changed.map((pluginId) => ({ pluginId, userId: input.userId }))).pipe(
					Effect.catchTag("SchemaError", Effect.die),
				);
			});

			const queueRevisionReplays = Effect.fn("FoldMarks.queueRevisionReplays")(function* (
				pluginId: PluginId,
			) {
				yield* requireTransaction;
				yield* jobs
					.enqueue(FoldRevisionReplayJob, { pluginId }, { key: pluginId })
					.pipe(Effect.catchTag("SchemaError", Effect.die));
			});

			return {
				route,
				absorb,
				enqueue,
				request,
				insertMany,
				markRefolds,
				declarations,
				markSubjects,
				queuePending,
				failRebuilds,
				queueRebuilds,
				entityChanged,
				queueResolved,
				publishUpdated,
				queueRefreshes,
				resolveTimeZone,
				mark: markEvents,
				queueUserRebuilds,
				queueRevisionReplay,
				queueRevisionReplays,
				markRelationshipSources,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
	);
}
