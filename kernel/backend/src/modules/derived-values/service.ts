import { DbError, unknownToMessage } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import {
	FOLD_LIMITS,
	FoldAbsorbed,
	FoldEventImage,
	FoldOutput,
	foldRollupSlots,
	type FoldSubjectInput,
	type FoldSubjectOutput,
	writesOnlySubjectState,
} from "@ryot-io/contract/modules/events/folds";
import {
	type PluginProjectionKeys,
	projectionKeyValues,
} from "@ryot-io/contract/modules/plugins/manifest/projections";
import type { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { AutomationExecutionId, EntityId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { parsePropertyValues } from "@ryot-io/contract/schema/property-values";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { jsonByteLength, jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { type SQL, sql } from "drizzle-orm";
import { Array as Arr, Context, DateTime, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import { lifecycleActor, rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { eventMutation } from "#modules/changes/changes";
import { DefinitionCatalog, foldOwnerPluginId } from "#modules/definitions/catalog";
import type { DomainLifecycleCommand } from "#modules/entities/write-context";
import type { EventMutation } from "#modules/events/mutations";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import { makeFoldScripts } from "#modules/scripts/executions/fold-scripts";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import type { WriteTransaction } from "#platform/db/write-transaction";

import {
	type FoldDeclaration,
	type FoldEventRow,
	foldImage,
	FoldMarks,
	foldRunKey,
	foldRuns,
	type FoldSubject,
	foldSubjectOf,
	foldValuesSql,
	ownsSubject,
	type QueuedFold,
	readFoldEvents,
	refreshTime,
	type ResolvedFold,
	rollupDaySql,
	sourceEntities,
} from "./marks";

type FoldInput = { readonly slug: string; readonly pluginId: null | string };

/** Whether `event` is one of the inputs, each named by its own parameters so the planner knows how many match. */
const isFoldInputSql = (event: SQL, inputs: ReadonlyArray<FoldInput>) =>
	inputs.length === 0
		? sql`false`
		: sql`(${sql.join(
				inputs.map(({ slug, pluginId }) =>
					pluginId === null
						? sql`(${event}.event_schema_slug = ${slug} and ${event}.event_schema_plugin_id is null)`
						: sql`(${event}.event_schema_slug = ${slug} and ${event}.event_schema_plugin_id = ${pluginId})`,
				),
				sql` or `,
			)})`;

/**
 * How a write folds the subjects it changed: an `eager` one right after its commit, any other through
 * jobs that run in the write's `lane`.
 */
export type FoldMode = { readonly eager: boolean; readonly lane: ExecutionLane };

export type ApplyFoldChanges = (
	transaction: WriteTransaction,
	input: {
		readonly userId: UserId;
		readonly command: DomainLifecycleCommand;
		readonly changes: ReadonlyArray<EventMutation>;
	},
) => Effect.Effect<void, unknown>;

/**
 * How a fold writes its results: `commit` runs a transaction that queues whatever its writes change
 * and returns the subjects it queued, and `apply` applies a fold's event changes in it.
 */
export type FoldWriter = {
	readonly apply: ApplyFoldChanges;
	readonly commit: <A>(
		work: (transaction: WriteTransaction) => Effect.Effect<A, DbError>,
	) => Effect.Effect<{ readonly value: A; readonly queued: ReadonlyArray<QueuedFold> }, DbError>;
};

type Consumed = { readonly eventId: string; readonly version: number };

type Results = ReadonlyArray<{ readonly prepared: Prepared; readonly item: FoldSubjectOutput }>;

type Binding = NonNullable<
	Effect.Success<ReturnType<Effect.Success<typeof makeFoldScripts>["resolve"]>>
>;

type Changed = {
	readonly subject: FoldSubject;
	readonly command: DomainLifecycleCommand;
	readonly changes: ReadonlyArray<EventMutation>;
};

type Run = {
	readonly userId: UserId;
	readonly binding: Binding;
	readonly pluginId: PluginId;
	readonly subjects: ReadonlyArray<Prepared>;
};

type RollupRow = ReturnType<typeof foldRollupSlots> & {
	readonly rollup: string;
	readonly rowKey: string;
	readonly subjectEntityId: string;
};

type Target = {
	readonly id: string;
	readonly subjectEntityId: string;
	readonly schemaSlug: null | string;
	readonly keys: undefined | PluginProjectionKeys;
	readonly propertiesSchema: PropertySchema<unknown>;
};

/**
 * A subject's input and its cost within a run's subject list, with the stored state it was built from:
 * the subject row's revision and value version, and the absorbed values and changes it consumes.
 */
type Prepared = {
	readonly cost: number;
	readonly version: number;
	readonly revision: number;
	readonly entry: ResolvedFold;
	readonly input: FoldSubjectInput;
	readonly absorbed: ReadonlyArray<string>;
	readonly consumed: ReadonlyArray<Consumed>;
};

type OutputRow = {
	readonly value: JsonValue;
	readonly targetId: string;
	readonly sortAt: null | string;
	readonly subjectEntityId: string;
	readonly filterKey: null | string;
	readonly schemaSlug: null | string;
	readonly kind: "event" | "relationship";
};

type StoredRow = {
	readonly version: number;
	readonly value: JsonValue;
	readonly targetId: string;
	readonly replay: null | boolean;
	readonly revision: null | number;
	readonly subjectEntityId: string;
	readonly kind: "change" | "subject" | "absorbed";
	readonly status: null | "ready" | "failed" | "pending";
};

class FoldFailed extends Schema.TaggedError<FoldFailed, { readonly brand: unique symbol }>()(
	"FoldFailed",
	{ message: Schema.String },
) {}

const REBUILD_PAGE = 500;

const namesExactly = (entries: ReadonlyArray<{ readonly name: string }>, values: object) =>
	entries.length === Object.keys(values).length &&
	entries.every(({ name }) => Object.hasOwn(values, name));

const slots = (prefix: string, count: number) =>
	Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);

const rollupDimensions = slots("dimension", FOLD_LIMITS.rollupDimensions);

const rollupMeasures = slots("measure", FOLD_LIMITS.rollupMeasures);

const rollupValueColumns = sql.raw([...rollupDimensions, ...rollupMeasures].join(", "));

const rollupValues = sql.raw(
	[
		...rollupDimensions.map((_, index) => `r.dimensions ->> ${index}`),
		...rollupMeasures.map((_, index) => `(r.measures ->> ${index})::double precision`),
	].join(", "),
);

const rollupColumns = ["subject_entity_id", "at", "day", ...rollupDimensions, ...rollupMeasures];

const rollupRow = (prefix: string) =>
	sql.raw(rollupColumns.map((name) => `${prefix}${name}`).join(", "));

// A subject costs its JSON bytes plus the separator before it; the first subject needs none.
const RUN_CAPACITY = FOLD_LIMITS.inputBytes - JSON.stringify({ subjects: [] }).length + 1;

const failure = (message: string) => new FoldFailed({ message });

const asDbError = Effect.mapError((error: { readonly message: string }) =>
	error instanceof DbError ? error : new DbError({ message: error.message }),
);

const costOf = (input: FoldSubjectInput) => {
	const bytes = jsonByteLength(input);
	return bytes === null || bytes + 1 > RUN_CAPACITY ? null : bytes + 1;
};

const subjectIds = (results: Results) =>
	results.map(({ prepared }) => prepared.entry.subject.entityId);

/** Packs subjects into runs first-fit by decreasing cost, each within the input bound and subject count. */
const pack = (prepared: ReadonlyArray<Prepared>) => {
	const runs: Array<{ cost: number; subjects: Array<Prepared> }> = [];
	for (const item of [...prepared].sort((left, right) => right.cost - left.cost)) {
		const run = runs.find(
			(candidate) =>
				candidate.subjects.length < FOLD_LIMITS.runSubjects &&
				candidate.cost + item.cost <= RUN_CAPACITY,
		);
		if (run) {
			run.cost += item.cost;
			run.subjects.push(item);
		} else {
			runs.push({ cost: item.cost, subjects: [item] });
		}
	}
	return runs.map(({ subjects }) =>
		subjects.sort((left, right) =>
			compareCodeUnits(left.entry.subject.entityId, right.entry.subject.entityId),
		),
	);
};

const applyChanges = (
	transaction: WriteTransaction,
	changed: ReadonlyArray<Changed>,
	apply: ApplyFoldChanges,
) =>
	Effect.forEach(
		changed,
		({ subject, command, changes }) =>
			apply(transaction, { command, changes, userId: subject.userId }).pipe(
				Effect.mapError((error) =>
					failure(`Fold changes could not be applied: ${unknownToMessage(error)}`),
				),
			),
		{ discard: true },
	);

export class Folds extends Context.Service<Folds>()(
	"@ryot-io/kernel-backend/modules/derived-values/service/Folds",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const definitions = yield* DefinitionCatalog;
			const marks = yield* FoldMarks.make;
			const scripts = yield* makeFoldScripts;
			const calls = yield* ScriptCalls;
			const random = yield* SecureRandom.SecureRandom;

			const { route, declarations, queuePending, queueResolved, publishUpdated } = marks;

			const outputTargets = Effect.fn("Folds.outputTargets")(function* (
				transaction: WriteTransaction,
				userId: UserId,
				pluginId: PluginId,
				subjects: ReadonlyArray<FoldDeclaration>,
				outputs: ReadonlyArray<FoldSubjectOutput>,
			) {
				const catalog = yield* definitions.forUser(userId, transaction);
				const eventIds = outputs.flatMap((output) => output.events.map(({ eventId }) => eventId));
				const events =
					eventIds.length === 0
						? []
						: yield* readFoldEvents(
								session,
								sql`v.user_id = ${userId} and v.id in (${foldValuesSql(eventIds)})`,
							);
				const owners = yield* declarations(userId, events.flatMap(sourceEntities), transaction);
				const eventTargets = new Map<string, Target>();
				for (const row of events) {
					const propertiesSchema = catalog.eventSchemas.find(
						(schema) =>
							schema.isEffective &&
							schema.slug === row.eventSchemaSlug &&
							schema.pluginId === pluginId &&
							schema.entitySchemaSlug === row.entitySchemaSlug,
					)?.projection?.propertiesSchema;
					const owner = foldSubjectOf(row, owners, pluginId);
					if (propertiesSchema && owner) {
						eventTargets.set(row.id, {
							id: row.id,
							keys: undefined,
							propertiesSchema,
							schemaSlug: null,
							subjectEntityId: owner.entityId,
						});
					}
				}
				const relationshipIds = outputs.flatMap((output) =>
					output.relationships.map(({ relationshipId }) => relationshipId),
				);
				const relationshipRows =
					relationshipIds.length === 0
						? []
						: yield* session.run((db) =>
								db.execute<{ id: string; slug: string; sourceEntityId: string }>(
									sql`select r.id, r.relationship_schema_slug as slug, r.source_entity_id as "sourceEntityId"
									from relationship r
									where r.user_id = ${userId}
										and r.source_entity_id in (${foldValuesSql(subjects.map(({ entityId }) => entityId))})
										and r.relationship_schema_plugin_id = ${pluginId}
										and r.id in (${foldValuesSql(relationshipIds)})`,
									"objects",
								),
							);
				const relationshipTargets = new Map(
					relationshipRows.flatMap(({ id, slug, sourceEntityId }) => {
						const projection = catalog.relationshipSchemas.find(
							(schema) =>
								schema.isEffective && schema.slug === slug && schema.pluginId === pluginId,
						)?.projection;
						return projection
							? [
									[
										id,
										{
											id,
											schemaSlug: slug,
											keys: projection.keys,
											subjectEntityId: sourceEntityId,
											propertiesSchema: projection.propertiesSchema,
										},
									] as const,
								]
							: [];
					}),
				);
				return { events: eventTargets, relationships: relationshipTargets };
			});

			const validated = Effect.fnUntraced(function* (
				kind: "event" | "relationship",
				subjectEntityId: string,
				targets: ReadonlyMap<string, Target>,
				outputs: ReadonlyArray<{ readonly id: string; readonly properties: unknown }>,
			) {
				if (new Set(outputs.map(({ id }) => id)).size !== outputs.length) {
					return yield* failure(`Fold returned more than one value for a ${kind}`);
				}
				return yield* Effect.forEach(outputs, (output) =>
					Effect.gen(function* () {
						const target = targets.get(output.id);
						if (target?.subjectEntityId !== subjectEntityId) {
							return yield* failure(`Fold returned a value for an unrelated ${kind}`);
						}
						const invalid = () => failure(`Fold returned invalid ${kind} properties`);
						const properties = yield* parsePropertyValues({
							kind: "Projection",
							properties: output.properties,
							propertiesSchema: target.propertiesSchema,
						}).pipe(Effect.mapError(invalid));
						const value = yield* Schema.decodeUnknownEffect(JsonValue)(properties).pipe(
							Effect.mapError(invalid),
						);
						return {
							kind,
							value,
							subjectEntityId,
							targetId: output.id,
							schemaSlug: target.schemaSlug,
							...projectionKeyValues(target.keys, properties),
						} satisfies OutputRow;
					}),
				);
			});

			/**
			 * A subject's rollup rows, each of a rollup its fold declares, with exactly the declared
			 * dimensions and measures and counts that are non-negative integers.
			 */
			const rolledUp = Effect.fnUntraced(function* (
				declaration: FoldDeclaration,
				subjectEntityId: string,
				rollups: NonNullable<FoldSubjectOutput["rollups"]>,
			) {
				const declared = new Map(
					(declaration.rollups ?? []).map((rollup) => [rollup.slug, rollup]),
				);
				return yield* Effect.forEach(
					Object.entries(rollups).flatMap(([rowKey, rows]) =>
						Object.entries(rows).map(([rollup, row]) => ({ row, rollup, rowKey })),
					),
					({ row, rollup, rowKey }) => {
						const rollupDeclaration = declared.get(rollup);
						if (
							!rollupDeclaration ||
							!namesExactly(rollupDeclaration.dimensions, row.dimensions) ||
							!namesExactly(rollupDeclaration.measures, row.measures) ||
							rollupDeclaration.measures.some(({ name, type }) => {
								const value = row.measures[name];
								return type === "count" && !(Number.isSafeInteger(value) && Number(value) >= 0);
							})
						) {
							return failure(`Fold returned an invalid ${rollup} rollup row`);
						}
						return Effect.succeed({
							rollup,
							rowKey,
							subjectEntityId,
							...foldRollupSlots(rollupDeclaration, row),
						} satisfies RollupRow);
					},
				);
			});

			/**
			 * Locks the subjects' entity rows, as every write that changes their events does first, so
			 * writing a fold's results waits behind those writes instead of deadlocking with them.
			 */
			const lockSubjects = (ids: ReadonlyArray<string>) =>
				session.run((db) =>
					db.execute(
						sql`select 1 from entity where id in (${foldValuesSql(ids)}) order by id for no key update`,
					),
				);

			const readStored = (userId: UserId, pluginId: PluginId, ids: ReadonlyArray<string>) =>
				session.run((db) =>
					db.execute<StoredRow>(
						sql`select kind, value, status, revision, replay, value_version as version,
							subject_entity_id as "subjectEntityId", target_id as "targetId"
						from derived_value
						where user_id = ${userId} and plugin_id = ${pluginId}
							and subject_entity_id in (${foldValuesSql(ids)}) and kind in ('subject', 'absorbed')
						union all
						select 'change', before, null, null, null, version, subject_entity_id, event_id
						from derived_change
						where user_id = ${userId} and plugin_id = ${pluginId}
							and subject_entity_id in (${foldValuesSql(ids)})
						order by 7, 8`,
						"objects",
					),
				);

			/**
			 * Builds the runs of one fold's pending subjects from their stored state, without locks: a
			 * stored change keeps its image before, its image after is the event now while it still
			 * belongs to the subject, and a change whose two images are equal drops out of the list.
			 */
			const prepare = Effect.fnUntraced(function* (
				userId: UserId,
				entries: Arr.NonEmptyReadonlyArray<ResolvedFold>,
			) {
				const [
					{
						declaration: { pluginId, scriptSlug },
					},
				] = entries;
				const binding = yield* scripts.resolve({ userId, pluginId, scriptSlug });
				if (!binding) {
					return yield* failure("Fold script is unavailable");
				}
				const stored = yield* readStored(
					userId,
					pluginId,
					entries.map(({ subject }) => subject.entityId).sort(),
				);
				const changed = [
					...new Set(stored.flatMap((row) => (row.kind === "change" ? [row.targetId] : []))),
				];
				const images =
					changed.length === 0
						? []
						: yield* readFoldEvents(
								session,
								sql`v.user_id = ${userId} and v.id in (${foldValuesSql(changed)})`,
							);
				const known = yield* declarations(userId, images.flatMap(sourceEntities));
				const now = new Map<string, FoldEventRow>(images.map((row) => [row.id, row]));
				const prepared = yield* Effect.forEach(entries, (entry) =>
					Effect.gen(function* () {
						const { entityId } = entry.subject;
						const rows = stored.filter((row) => row.subjectEntityId === entityId);
						const own = rows.find((row) => row.kind === "subject");
						if (own?.status !== "pending") {
							return [];
						}
						const absorbedRows = rows.filter((row) => row.kind === "absorbed");
						const absorbed = yield* Effect.forEach(absorbedRows, (row) =>
							Schema.decodeUnknownEffect(FoldAbsorbed)(row.value).pipe(
								Effect.mapError(() => failure("Absorbed fold value is invalid")),
							),
						);
						const changes = yield* Effect.forEach(
							rows.filter((row) => row.kind === "change"),
							(row) =>
								Schema.decodeUnknownEffect(Schema.NullOr(FoldEventImage))(row.value).pipe(
									Effect.mapBoth({
										onFailure: () => failure("Stored fold change is invalid"),
										onSuccess: (before) => {
											const image = now.get(row.targetId);
											return {
												before,
												version: row.version,
												eventId: row.targetId,
												after:
													image && foldSubjectOf(image, known, pluginId)?.entityId === entityId
														? foldImage(image)
														: null,
											};
										},
									}),
								),
						);
						const replay = { absorbed, changes: null, value: own.value, subjectEntityId: entityId };
						const replayCost = costOf(replay);
						if (replayCost === null) {
							return yield* failure(`Fold input exceeds ${FOLD_LIMITS.inputBytes} UTF-8 bytes`);
						}
						const state = {
							entry,
							version: own.version,
							revision: own.revision ?? 0,
							absorbed: absorbedRows.map(({ targetId }) => targetId),
							consumed: changes.map(({ eventId, version }) => ({ eventId, version })),
						};
						const list = changes.flatMap(({ after, before }) =>
							jsonValueEquals(before, after) ? [] : [{ after, before }],
						);
						if (!own.replay && absorbed.length === 0 && list.length <= FOLD_LIMITS.inputChanges) {
							const incremental = { ...replay, changes: list };
							const cost = costOf(incremental);
							if (cost !== null) {
								return [{ ...state, cost, input: incremental }];
							}
						}
						return [{ ...state, input: replay, cost: replayCost }];
					}),
				);
				return pack(prepared.flat()).map((subjects): Run => ({
					userId,
					binding,
					pluginId,
					subjects,
				}));
			});

			const runsOf = Effect.fnUntraced(function* (
				userId: UserId,
				pluginId: PluginId,
				entityIds: ReadonlyArray<EntityId>,
			) {
				const resolved = (yield* route({
					sources: [],
					subjects: entityIds.map((entityId) => ({ userId, entityId })),
				})).filter(({ declaration }) => declaration.pluginId === pluginId);
				const runs = yield* Effect.forEach(
					Object.values(Arr.groupBy(resolved, foldRunKey)),
					(entries) => prepare(userId, entries),
				);
				return runs.flat();
			});

			/**
			 * Reads the user's reporting time zone and keeps it until the commit, so a time-zone change,
			 * which locks the user before it resolves derived times again, waits for this write.
			 */
			const reportingTimeZone = Effect.fnUntraced(function* (userId: UserId) {
				const [row] = yield* session.run((db) =>
					db.execute<{ timeZone: unknown }>(
						sql`select preferences ->> 'reportingTimeZone' as "timeZone" from "user" where id = ${userId}
						for share`,
						"objects",
					),
				);
				return yield* Schema.decodeUnknownEffect(TimeZone)(row?.timeZone).pipe(
					Effect.mapError(() => failure("The user's reporting time zone is invalid")),
				);
			});

			/**
			 * Writes a run's outputs: replayed subjects replace theirs, incremental ones patch them. Each
			 * subject consumes exactly what it read: its absorbed values and each stored change still at the
			 * version it read. A subject becomes ready only while no write marked it since the run read it;
			 * otherwise its script may have read part of that write, so its next fold replays. A replayed
			 * subject's rollup rows are those it returned; an incremental one's returned row keys replace
			 * theirs. Its refresh time and its rollup rows' days are resolved in the user's reporting time
			 * zone. Returns each subject's revision after the write.
			 */
			const write = Effect.fnUntraced(function* (
				userId: UserId,
				pluginId: PluginId,
				timeZone: TimeZone,
				subjects: ReadonlyArray<{
					readonly value: JsonValue;
					readonly prepared: Prepared;
					readonly rows: ReadonlyArray<OutputRow>;
					readonly rollups: ReadonlyArray<RollupRow>;
					readonly rollupKeys: ReadonlyArray<string>;
					readonly refresh: FoldSubjectOutput["refresh"];
				}>,
			) {
				const rows = subjects.flatMap((subject) => subject.rows);
				const rollups = subjects.flatMap((subject) => subject.rollups);
				const entityIdOf = ({ prepared }: (typeof subjects)[number]) =>
					prepared.entry.subject.entityId;
				const replayed = subjects.flatMap((subject) =>
					subject.prepared.input.changes === null ? [entityIdOf(subject)] : [],
				);
				const patched = subjects.flatMap((subject) =>
					subject.prepared.input.changes === null ? [] : [entityIdOf(subject)],
				);
				if (replayed.length > 0) {
					yield* session.run((db) =>
						db.execute(sql`delete from derived_value where user_id = ${userId} and plugin_id = ${pluginId}
							and subject_entity_id in (${foldValuesSql(replayed)}) and kind in ('event', 'relationship')
							and (kind, target_id) not in (select * from jsonb_to_recordset(${JSON.stringify(
								rows.map((row) => ({ kind: row.kind, targetId: row.targetId })),
							)}::jsonb) as r(kind text, "targetId" text))`),
					);
				}
				if (patched.length > 0) {
					const removed = subjects.flatMap((subject) =>
						(subject.prepared.input.changes ?? []).flatMap((change) =>
							change.before && !change.after
								? [{ targetId: change.before.id, entityId: entityIdOf(subject) }]
								: [],
						),
					);
					if (removed.length > 0) {
						yield* session.run((db) =>
							db.execute(sql`delete from derived_value where user_id = ${userId} and plugin_id = ${pluginId}
								and kind = 'event' and (subject_entity_id, target_id) in (select * from jsonb_to_recordset(${JSON.stringify(
									removed,
								)}::jsonb) as r("entityId" text, "targetId" text))`),
						);
					}
					yield* session.run((db) =>
						db.execute(sql`delete from derived_value v where v.user_id = ${userId} and v.plugin_id = ${pluginId}
							and v.subject_entity_id in (${foldValuesSql(patched)}) and v.kind = 'relationship'
							and not exists (select 1 from relationship r where r.id = v.target_id
								and r.source_entity_id = v.subject_entity_id)`),
					);
				}
				const returned = subjects.flatMap((subject) =>
					subject.prepared.input.changes === null
						? []
						: subject.rollupKeys.map((rowKey) => ({ rowKey, entityId: entityIdOf(subject) })),
				);
				if (replayed.length > 0 || returned.length > 0) {
					yield* session.run((db) =>
						db.execute(sql`delete from derived_rollup where user_id = ${userId} and plugin_id = ${pluginId}
							and (subject_entity_id in (${foldValuesSql(replayed)})
								or (subject_entity_id, row_key) in (select * from jsonb_to_recordset(${JSON.stringify(
									returned,
								)}::jsonb) as r("entityId" text, "rowKey" text)))
							and (subject_entity_id, row_key, rollup) not in (select * from jsonb_to_recordset(${JSON.stringify(
								rollups.map((row) => ({
									rollup: row.rollup,
									rowKey: row.rowKey,
									entityId: row.subjectEntityId,
								})),
							)}::jsonb) as r("entityId" text, "rowKey" text, rollup text))`),
					);
				}
				const absorbed = subjects.flatMap(({ prepared }) => prepared.absorbed);
				if (absorbed.length > 0) {
					yield* session.run((db) =>
						db.execute(sql`delete from derived_value where user_id = ${userId} and plugin_id = ${pluginId}
							and kind = 'absorbed' and target_id in (${foldValuesSql(absorbed)})`),
					);
				}
				const consumed = subjects.flatMap((subject) =>
					subject.prepared.consumed.map((change) => ({ ...change, entityId: entityIdOf(subject) })),
				);
				if (consumed.length > 0) {
					yield* session.run((db) =>
						db.execute(sql`
							delete from derived_change d
							using jsonb_to_recordset(${JSON.stringify(consumed)}::jsonb)
								as c("entityId" text, "eventId" text, version integer)
							where d.user_id = ${userId} and d.plugin_id = ${pluginId} and d.subject_entity_id = c."entityId"
								and d.event_id = c."eventId" and d.version = c.version
						`),
					);
				}
				if (rows.length > 0) {
					yield* session.run((db) =>
						db.execute(sql`
							insert into derived_value as v
								(user_id, kind, target_id, subject_entity_id, plugin_id, value,
									target_schema_slug, filter_key, sort_at)
							select ${userId}, r.kind, r."targetId", r."subjectEntityId", ${pluginId},
								coalesce(r.value, 'null'::jsonb), r."schemaSlug", r."filterKey", r."sortAt"
							from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
								as r(kind text, "targetId" text, "subjectEntityId" text, value jsonb,
									"schemaSlug" text, "filterKey" text, "sortAt" timestamptz)
							order by 2, 3
							on conflict (user_id, plugin_id, kind, target_id) do update set value = excluded.value,
								revision = v.revision + 1, subject_entity_id = excluded.subject_entity_id,
								target_schema_slug = excluded.target_schema_slug, filter_key = excluded.filter_key,
								sort_at = excluded.sort_at, updated_at = now()
							where v.value is distinct from excluded.value
								or v.subject_entity_id <> excluded.subject_entity_id
								or (v.target_schema_slug, v.filter_key, v.sort_at)
									is distinct from (excluded.target_schema_slug, excluded.filter_key, excluded.sort_at)
						`),
					);
				}
				if (rollups.length > 0) {
					const day = rollupDaySql(sql`r.at`, timeZone);
					yield* session.run((db) =>
						db.execute(sql`
							insert into derived_rollup as d
								(user_id, plugin_id, subject_entity_id, row_key, rollup, at, day, ${rollupValueColumns})
							select ${userId}, ${pluginId}, r."subjectEntityId", r."rowKey", r.rollup, r.at,
								case when r.at is null then r.date::timestamp at time zone 'UTC' else ${day} end,
								${rollupValues}
							from jsonb_to_recordset(${JSON.stringify(rollups)}::jsonb)
								as r("subjectEntityId" text, "rowKey" text, rollup text, at timestamptz, date date,
									dimensions jsonb, measures jsonb)
							order by 5, 3, 4
							on conflict (user_id, plugin_id, rollup, subject_entity_id, row_key) do update
								set (${rollupRow("")}) = (${rollupRow("excluded.")})
							where (${rollupRow("d.")}) is distinct from (${rollupRow("excluded.")})
						`),
					);
				}
				const written = yield* session.run((db) =>
					db.execute<{ targetId: string; revision: number }>(
						sql`update derived_value v set value = coalesce(s.value, 'null'::jsonb),
							status = case when v.revision = s.revision then 'ready' else v.status end,
							replay = v.revision <> s.revision,
							revision = v.revision + 1, value_version = v.value_version + 1,
							refresh_on = s."refreshOn", refresh_at = s."refreshAt", updated_at = now()
						from jsonb_to_recordset(${JSON.stringify(
							subjects.map((subject) => {
								const refresh = refreshTime(subject.refresh, timeZone);
								return {
									value: subject.value,
									refreshAt: refresh.at,
									refreshOn: refresh.on,
									entityId: entityIdOf(subject),
									revision: subject.prepared.revision,
								};
							}),
						)}::jsonb) as s("entityId" text, value jsonb, revision integer, "refreshOn" date, "refreshAt" timestamptz)
						where v.user_id = ${userId} and v.plugin_id = ${pluginId} and v.kind = 'subject'
							and v.target_id = s."entityId"
						returning v.target_id as "targetId", v.revision`,
						"objects",
					),
				);
				return new Map(written.map((row) => [row.targetId, row.revision]));
			});

			const commandOf = Effect.fnUntraced(function* (
				subject: FoldSubject,
				pluginId: PluginId,
				writeContext: DomainLifecycleCommand["writeContext"],
				lane: ExecutionLane,
			) {
				return {
					writeContext,
					...rootLifecycleCommand({
						lane,
						source: "api",
						...lifecycleActor({ userId: subject.userId }),
						itemIdentity: `fold:${subject.entityId}`,
						occurredAt: DateTime.formatIso(yield* DateTime.now),
						executionId: AutomationExecutionId.make(
							`fold:${subject.userId}:${pluginId}:${subject.entityId}`,
						),
					}),
				} satisfies DomainLifecycleCommand;
			});

			const execute = Effect.fnUntraced(function* (run: Run, lane: ExecutionLane) {
				const result = yield* calls.run(
					{
						lane,
						principal: run.binding.principal,
						contextBytes: FOLD_LIMITS.inputBytes,
						executionId: `fold-${yield* random.uuidV4()}`,
						input: { subjects: run.subjects.map(({ input }) => input) },
					},
					FoldOutput,
				);
				if (result.error) {
					return yield* failure(
						`Fold failed with ${result.error.kind} during ${result.error.phase}: ${result.error.message}`,
					);
				}
				const { output } = result;
				if (output.subjects.length !== run.subjects.length) {
					return yield* failure("Fold must return one result per subject");
				}
				return yield* Effect.forEach(run.subjects, (prepared) => {
					const item = output.subjects.find(
						({ subjectEntityId }) => subjectEntityId === prepared.entry.subject.entityId,
					);
					return item
						? Effect.succeed({ item, prepared })
						: failure("Fold must return one result per subject");
				});
			});

			const persist = Effect.fnUntraced(function* (
				transaction: WriteTransaction,
				run: Run,
				results: Results,
				input: { readonly timeZone: TimeZone; readonly lane: ExecutionLane },
			) {
				const changed: Array<Changed> = [];
				if (results.length === 0) {
					return { changed, revisions: new Map<string, number>() };
				}
				const found = yield* outputTargets(
					transaction,
					run.userId,
					run.pluginId,
					results.map(({ prepared }) => prepared.entry.declaration),
					results.map(({ item }) => item),
				);
				const writes = [];
				for (const { item, prepared } of results) {
					const { subject, declaration } = prepared.entry;
					if (
						new TextEncoder().encode(stableStringify(item.value)).length > FOLD_LIMITS.valueBytes
					) {
						return yield* failure("Fold value exceeds its size limit");
					}
					if (!ownsSubject(declaration) && !writesOnlySubjectState(item)) {
						return yield* failure(
							"A fold of another owner's subject can write only its value and rollup rows",
						);
					}
					const rows = [
						...(yield* validated(
							"event",
							subject.entityId,
							found.events,
							item.events.map(({ eventId, properties }) => ({ properties, id: eventId })),
						)),
						...(yield* validated(
							"relationship",
							subject.entityId,
							found.relationships,
							item.relationships.map(({ properties, relationshipId }) => ({
								properties,
								id: relationshipId,
							})),
						)),
					];
					const rollups = yield* rolledUp(declaration, subject.entityId, item.rollups ?? {});
					const changes = yield* Effect.forEach(item.changes, (change) =>
						eventMutation(change, (reference) =>
							reference.kind === "existing"
								? Effect.succeed(reference.entityId)
								: Effect.fail(failure("Fold event creates name existing entities")),
						),
					);
					writes.push({
						rows,
						rollups,
						prepared,
						value: item.value,
						refresh: item.refresh,
						rollupKeys: Object.keys(item.rollups ?? {}),
					});
					if (changes.length > 0) {
						changed.push({
							subject,
							changes,
							command: yield* commandOf(subject, run.pluginId, run.binding.principal, input.lane),
						});
					}
				}
				return {
					changed,
					revisions: yield* write(run.userId, run.pluginId, input.timeZone, writes),
				};
			});

			/** Marks subjects' last folds failed; their next folds replay in full. */
			const failed = Effect.fn("Folds.failed")(function* (
				userId: UserId,
				pluginId: PluginId,
				entityIds: ReadonlyArray<string>,
			) {
				yield* session.run((db) =>
					db.execute(sql`update derived_value set status = 'failed', replay = true,
						revision = revision + 1, updated_at = now()
						where user_id = ${userId} and plugin_id = ${pluginId} and kind = 'subject'
							and target_id in (${foldValuesSql(entityIds)})`),
				);
			});

			/**
			 * Writes a run's results in the writer's transaction and applies the changes they ask for. A
			 * subject whose value another fold wrote since the run read it is lost and runs again from the
			 * new state. One that asks for changes again while only this fold's own writes marked it since
			 * this fold wrote it, at the revision `written` expects, is marked failed. Returns the written
			 * subjects' revisions.
			 */
			const commitRun = Effect.fnUntraced(function* (
				transaction: WriteTransaction,
				run: Run,
				results: Results,
				input: { readonly lane: ExecutionLane; readonly written: ReadonlyMap<string, number> },
				apply: ApplyFoldChanges,
			) {
				const ids = run.subjects.map(({ entry }) => entry.subject.entityId).sort();
				const timeZone = yield* reportingTimeZone(run.userId);
				yield* lockSubjects(ids);
				const versions = new Map(
					(yield* session.run((db) =>
						db.execute<{ version: number; targetId: string }>(
							sql`select target_id as "targetId", value_version as version from derived_value
							where user_id = ${run.userId} and plugin_id = ${run.pluginId} and kind = 'subject'
								and target_id in (${foldValuesSql(ids)})
							order by target_id for update`,
							"objects",
						),
					)).map((row) => [row.targetId, row.version]),
				);
				const current = results.filter(
					({ prepared }) => versions.get(prepared.entry.subject.entityId) === prepared.version,
				);
				const kept = current.filter(
					({ item, prepared }) =>
						item.changes.length > 0 &&
						input.written.get(prepared.entry.subject.entityId) === prepared.revision,
				);
				const applied = current.filter((result) => !kept.includes(result));
				if (kept.length > 0) {
					yield* failed(run.userId, run.pluginId, subjectIds(kept));
				}
				const { changed, revisions } = yield* persist(transaction, run, applied, {
					timeZone,
					lane: input.lane,
				});
				yield* applyChanges(transaction, changed, apply);
				return {
					revisions,
					kept: subjectIds(kept),
					lost: subjectIds(
						results.filter(({ prepared }) => {
							const version = versions.get(prepared.entry.subject.entityId);
							return version !== undefined && version !== prepared.version;
						}),
					),
				};
			});

			/**
			 * Folds the user's subjects that have work, with no transaction open while a script runs: each
			 * run reads its subjects' stored state without locks, runs the script, and writes its results in
			 * a short transaction. A subject another fold wrote meanwhile runs again from the new state, and
			 * so does every subject the written changes queued, until none is left. Returns whether it wrote
			 * any subject.
			 */
			const fold = Effect.fn("Folds.fold")(function* (
				input: {
					readonly userId: UserId;
					readonly pluginId: PluginId;
					readonly lane: ExecutionLane;
					readonly entityIds: ReadonlyArray<EntityId>;
				},
				writer: FoldWriter,
			) {
				const written = new Map<string, number>();
				const kept: Array<string> = [];
				let entityIds = input.entityIds;
				while (entityIds.length > 0) {
					const next = new Set<EntityId>();
					for (const run of yield* runsOf(input.userId, input.pluginId, entityIds)) {
						const results = yield* execute(run, input.lane);
						const { value, queued } = yield* writer.commit((transaction) =>
							commitRun(
								transaction,
								run,
								results,
								{ written, lane: input.lane },
								writer.apply,
							).pipe(asDbError),
						);
						const own = new Set(
							queued.flatMap(({ userId, pluginId, entityId }) =>
								userId === input.userId && pluginId === input.pluginId ? [entityId] : [],
							),
						);
						for (const entityId of own) {
							const revision = value.revisions.get(entityId) ?? written.get(entityId);
							if (revision !== undefined) {
								written.set(entityId, revision + 1);
							}
							next.add(entityId);
						}
						for (const [entityId, revision] of value.revisions) {
							if (!own.has(EntityId.make(entityId))) {
								written.set(entityId, revision);
							}
						}
						kept.push(...value.kept);
						for (const entityId of value.lost) {
							next.add(EntityId.make(entityId));
						}
					}
					entityIds = [...next].sort();
				}
				if (kept.length > 0) {
					return yield* failure("Fold kept changing its own events");
				}
				return written.size > 0;
			}, asDbError);

			const subjectsOfPlugin = Effect.fn("Folds.subjectsOfPlugin")(function* (input: {
				userId: UserId;
				pluginId: PluginId;
				after: null | string;
				inputs: ReadonlyArray<FoldInput>;
				projectedRelationships: ReadonlyArray<string>;
			}) {
				const { after } = input;
				const past = (id: SQL) => (after === null ? sql`` : sql`and ${id} > ${after}`);
				const projected = sql`r.user_id = ${input.userId} and r.relationship_schema_plugin_id = ${input.pluginId}
					and ${
						input.projectedRelationships.length === 0
							? sql`false`
							: sql`r.relationship_schema_slug in (${sql.join(
									input.projectedRelationships.map((slug) => sql`${slug}`),
									sql`, `,
								)})`
					}`;
				const stored = sql`s.user_id = ${input.userId} and s.plugin_id = ${input.pluginId} and s.kind = 'subject'`;
				// Each source reads its own page in index order: a page over their union rereads the
				// person's whole library.
				const rows = yield* session.run((db) =>
					db.execute<{
						entityId: string;
						hasSubjectRow: boolean;
						eventSchemaSlug: null | string;
						sessionEntityId: null | string;
						hasProjectedRelationship: boolean;
						eventSchemaPluginId: null | string;
					}>(
						sql`with page as (
							select entity_id from (
								(select distinct e.entity_id from event e
									where e.user_id = ${input.userId} and ${isFoldInputSql(sql`e`, input.inputs)} ${past(sql`e.entity_id`)}
									order by e.entity_id limit ${REBUILD_PAGE})
								union (select distinct r.source_entity_id from relationship r
									where ${projected} ${past(sql`r.source_entity_id`)}
									order by r.source_entity_id limit ${REBUILD_PAGE})
								union (select s.target_id from derived_value s
									where ${stored} ${past(sql`s.target_id`)}
									order by s.target_id limit ${REBUILD_PAGE})
							) subjects
							order by entity_id limit ${REBUILD_PAGE}
						)
						select distinct page.entity_id as "entityId", v.session_entity_id as "sessionEntityId",
							v.event_schema_slug as "eventSchemaSlug", v.event_schema_plugin_id as "eventSchemaPluginId",
							exists (select 1 from relationship r
								where ${projected} and r.source_entity_id = page.entity_id) as "hasProjectedRelationship",
							exists (select 1 from derived_value s
								where ${stored} and s.target_id = page.entity_id) as "hasSubjectRow"
						from page left join event v on v.entity_id = page.entity_id
							and v.user_id = ${input.userId} and ${isFoldInputSql(sql`v`, input.inputs)}
						order by 1`,
						"objects",
					),
				);
				const resolved = (yield* route({
					subjects: rows
						.filter((row) => row.hasProjectedRelationship || row.hasSubjectRow)
						.map((row) => ({ userId: input.userId, entityId: EntityId.make(row.entityId) })),
					sources: rows.flatMap((row) =>
						row.eventSchemaSlug === null
							? []
							: [
									{
										userId: input.userId,
										entityId: row.entityId,
										eventSchemaSlug: row.eventSchemaSlug,
										sessionEntityId: row.sessionEntityId,
										eventSchemaPluginId: row.eventSchemaPluginId,
									},
								],
					),
				})).filter(({ declaration }) => declaration.pluginId === input.pluginId);
				const entities = new Set(rows.map((row) => row.entityId));
				const routed = new Set(resolved.map(({ subject }) => subject.entityId));
				return {
					resolved,
					after: entities.size < REBUILD_PAGE ? null : (rows.at(-1)?.entityId ?? null),
					unrouted: [
						...new Set(
							rows.flatMap((row) =>
								row.hasSubjectRow && !routed.has(EntityId.make(row.entityId)) ? [row.entityId] : [],
							),
						),
					],
				};
			});

			const rebuild = Effect.fn("Folds.rebuild")(function* (input: {
				userId: UserId;
				pluginId: PluginId;
			}) {
				const catalog = yield* definitions.forUser(input.userId);
				const projectedRelationships = catalog.relationshipSchemas
					.filter(
						(schema) =>
							schema.isEffective &&
							schema.pluginId === input.pluginId &&
							schema.projection !== null,
					)
					.map((schema) => schema.slug);
				const inputs = catalog.folds.flatMap((declared) =>
					declared.pluginId === input.pluginId && foldRuns(declared)
						? declared.events.flatMap(({ owner, eventSchemaSlug }) => {
								const pluginId = foldOwnerPluginId(declared, owner);
								return pluginId === undefined ? [] : [{ pluginId, slug: eventSchemaSlug }];
							})
						: [],
				);
				const [marker] = yield* session.run((db) =>
					db.execute<{ revision: number }>(
						sql`select revision from derived_rebuild
						where user_id = ${input.userId} and plugin_id = ${input.pluginId}`,
						"objects",
					),
				);
				let after: null | string = null;
				do {
					const page = yield* session.transaction(
						Effect.gen(function* () {
							const found = yield* subjectsOfPlugin({
								...input,
								after,
								inputs,
								projectedRelationships,
							});
							yield* queueResolved(found.resolved);
							if (found.unrouted.length > 0) {
								const unrouted = foldValuesSql(found.unrouted);
								yield* session.run((db) =>
									db.execute(sql`update derived_value set status = 'ready'
										where user_id = ${input.userId} and plugin_id = ${input.pluginId} and kind = 'subject'
											and status = 'pending' and target_id in (${unrouted})`),
								);
								yield* session.run((db) =>
									db.execute(sql`delete from derived_value
										where user_id = ${input.userId} and plugin_id = ${input.pluginId}
											and kind in ('event', 'relationship') and subject_entity_id in (${unrouted})`),
								);
								yield* session.run((db) =>
									db.execute(sql`delete from derived_rollup
										where user_id = ${input.userId} and plugin_id = ${input.pluginId}
											and subject_entity_id in (${unrouted})`),
								);
							}
							if (found.after === null && marker !== undefined) {
								yield* session.run((db) =>
									db.execute(sql`delete from derived_rebuild
										where user_id = ${input.userId} and plugin_id = ${input.pluginId}
											and revision = ${marker.revision}`),
								);
							}
							if (found.after === null || found.unrouted.length > 0) {
								yield* publishUpdated(input.userId);
							}
							return found.after;
						}),
					);
					after = page;
				} while (after !== null);
			});

			return { fold, failed, rebuild, queue: queuePending };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(
			Layer.mergeAll(SandboxRepository.layer, PluginRuntimeResolverLive, DefinitionCatalog.layer),
		),
	);
}
