import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import {
	type FoldEventChange,
	type FoldEventImage,
	FoldInput,
	type FoldRefresh,
	type FoldRollupRow,
	type FoldRollups,
	type FoldSubjectInput,
} from "@ryot-io/contract/modules/events/folds";
import type { PluginFoldRollup, PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	EntityId,
	EntitySchemaSlug,
	EventId,
	EventSchemaSlug,
	PluginId,
	type PluginPackageId,
	RelationshipId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import {
	defaultUserPreferences,
	type UserPreferencesPatch,
} from "@ryot-io/contract/schema/user-preferences";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { SANDBOX_LIMITS, sandboxContextError } from "@ryot-io/sandbox/protocol/limits";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { partialFake } from "@ryot-io/testing/fakes";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq } from "drizzle-orm";
import { Context, DateTime, Effect, Exit, Layer, Option, Ref, Schema } from "effect";
import type { SecureRandom } from "effect/crypto";
import { TestClock } from "effect/testing";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { AuthService } from "#modules/accounts/auth/service";
import { UserSettingsService } from "#modules/accounts/preferences/service";
import { noLifecycleWorkLayer } from "#modules/automations/lifecycle.test-support";
import { BackupExportRepository } from "#modules/backups/export/repository";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { EventMutationsLive } from "#modules/events/layer";
import { EventMutations } from "#modules/events/mutations";
import { EventsRepository } from "#modules/events/repository";
import { pluginNeedsUpdate } from "#modules/plugins/builds/rebuild-queue";
import { PluginRevisionActivationLive } from "#modules/plugins/layer";
import { PluginRevisionActivation } from "#modules/plugins/packages/revision-activation";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { installForUser } from "#modules/plugins/store.test-support";
import { RelationshipsRepository } from "#modules/relationships/repository";
import type { ScriptCall } from "#modules/scripts/executions/calls";
import { scriptCallsLayer } from "#modules/scripts/executions/calls.test-support";
import { FoldScriptsLive } from "#modules/scripts/executions/fold-scripts";
import type { SandboxExecutionResult } from "#modules/scripts/executions/result";
import { DatabaseSession } from "#platform/db/session";
import { WriteTransaction } from "#platform/db/write-transaction";
import { JobQueue } from "#platform/jobs/queue";
import { JobHandlers } from "#platform/jobs/worker";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { FoldJobsLive } from "./jobs";
import { FoldJob, FoldMarks, FoldRebuildJob } from "./marks";
import { type ApplyFoldChanges, Folds, type FoldWriter } from "./service";

const userId = UserId.make("owner");

const authoredSchema = {
	fields: {
		value: { description: "Value", type: "string" as const, label: { key: "test.value" } },
	},
};

const propertiesSchema = {
	fields: {
		value: {
			description: "Value",
			type: "string" as const,
			label: { key: "test.value", namespace: KERNEL_NAMESPACE },
		},
	},
};

const eventSchemaName = { key: "test.changed", namespace: KERNEL_NAMESPACE };

const linkProjectionSchema = {
	unknownKeys: "strict" as const,
	fields: {
		lastAt: { description: "Last", type: "datetime" as const, label: { key: "test.last" } },
		state: {
			description: "State",
			type: "string" as const,
			label: { key: "test.state" },
			validation: { maxLength: 32 },
		},
		phase: {
			description: "Phase",
			type: "string" as const,
			label: { key: "test.phase" },
			validation: { maxLength: 32 },
		},
	},
};

const activityRollup = {
	slug: "activity",
	dimensions: [
		{ name: "kind", type: "string" },
		{ name: "item", type: "entity" },
	],
	measures: [
		{ name: "amount", type: "number" },
		{ type: "count", name: "occurrences" },
	],
} as const satisfies PluginFoldRollup;

const self = { kind: "self" } as const;

const foldedPackage = (
	packageId: PluginPackageId,
	version: string,
	scriptHash = "fold",
	keys = { sort: "lastAt", filter: "state" },
	rollups: ReadonlyArray<PluginFoldRollup> = [activityRollup],
) => {
	const plugin = revisionPackage("folded", "v1", "folded-entity", packageId);
	const [entity] = plugin.manifest.entitySchemas;
	const [link] = plugin.manifest.relationshipSchemas;
	assert(entity && link);
	const manifest = {
		...plugin.manifest,
		relationshipSchemas: [
			{ ...link, projection: { keys, propertiesSchema: linkProjectionSchema } },
		],
		scripts: plugin.manifest.scripts.map((script) =>
			script.slug === "folded.task" ? { ...script, kind: "fold" as const } : script,
		),
		entitySchemas: [
			{
				...entity,
				eventSchemas: [
					{
						slug: "changed",
						name: { key: "test.changed" },
						propertiesSchema: authoredSchema,
						history: { calculatedBy: "value" },
						projection: { propertiesSchema: authoredSchema },
					},
				],
			},
		],
		folds: [
			{
				rollups,
				scriptSlug: "folded.task",
				subject: { owner: self, entitySchemaSlug: "folded-entity" },
				events: [{ owner: self, eventSchemaSlug: "changed" }] as const,
				entityProperties: [
					{ owner: self, properties: ["kind"] as const, entitySchemaSlug: "folded-entity" },
				],
			},
		],
	};
	return {
		...plugin,
		manifest,
		contentHash: `folded-${version}`,
		scripts: plugin.scripts.map((script) =>
			script.slug === "folded.task"
				? Object.assign({}, script, {
						contentHash: scriptHash,
						metadata: { ...script.metadata, kind: "fold" as const },
					})
				: script,
		),
	};
};

const FoldCount = Schema.Struct({ runs: Schema.Int });

type FoldRun = (call: ScriptCall) => Effect.Effect<SandboxExecutionResult>;

type Recorded = {
	readonly subjectEntityId: string;
	readonly changes: null | ReadonlyArray<FoldEventChange>;
};

class InstalledFold extends Context.Service<InstalledFold, Ref.Ref<FoldRun>>()(
	"@ryot-io/kernel-backend/modules/derived-values/service.integration.test/InstalledFold",
) {}

const installedFoldCalls = Layer.unwrap(
	Effect.map(InstalledFold, (installed) =>
		scriptCallsLayer((call) => Effect.flatMap(Ref.get(installed), (run) => run(call))),
	),
).pipe(
	Layer.provideMerge(
		Layer.effect(
			InstalledFold,
			Ref.make<FoldRun>(() => Effect.die("No fold is installed")),
		),
	),
);

const testLayer = FoldJobsLive.pipe(
	Layer.provideMerge(Layer.mergeAll(Folds.layer, EventMutationsLive, JobHandlers.layer)),
	Layer.provideMerge(
		Layer.mergeAll(
			FoldScriptsLive,
			installedFoldCalls,
			EventsRepository.layer,
			EntitiesRepository.layer,
			RelationshipsRepository.layer,
			FoldMarks.layer,
			JobQueue.layer,
			noLifecycleWorkLayer,
			PluginRevisionActivationLive,
		),
	),
	Layer.provideMerge(Layer.merge(revisionDatabaseLayer, makeAppConfigLayer())),
);

const runFoldJob = (pluginId: string, entityIds: ReadonlyArray<EntityId>, attempt = 1) =>
	Effect.gen(function* () {
		const handler = (yield* JobHandlers).get("fold");
		assert(handler);
		return yield* handler.run(
			{ userId, entityIds, pluginId: PluginId.make(pluginId) },
			{ attempt, final: false, id: "fold-job" },
		);
	});

type LinkProjected = { readonly properties: object; readonly relationshipId: string };

type Projected = { readonly eventId: string; readonly properties: { readonly value: unknown } };

type SubjectFold = (
	subject: FoldSubjectInput,
) => Effect.Effect<{
	readonly value: unknown;
	readonly rollups?: FoldRollups;
	readonly refresh?: FoldRefresh;
	readonly events: ReadonlyArray<Projected>;
	readonly changes?: ReadonlyArray<unknown>;
	readonly relationships?: ReadonlyArray<LinkProjected>;
}>;

const countingFold: SubjectFold = (subject) =>
	Effect.succeed({
		value: { runs: runsOf(subject) + 1 },
		events: (subject.changes ?? []).flatMap(({ after }): Array<Projected> =>
			after ? [{ eventId: after.id, properties: { value: after.properties["value"] } }] : [],
		),
	});

const runsOf = (subject: FoldSubjectInput) =>
	Option.match(Schema.decodeUnknownOption(FoldCount)(subject.value), {
		onNone: () => 0,
		onSome: ({ runs }) => runs,
	});

/**
 * Installs a fold over `count` new subjects, recording every run's subjects after checking that its
 * input fits the context bound the run declares.
 */
const setup = Effect.fn(function* (
	fold: SubjectFold = countingFold,
	count?: number,
	owner: null | UserId = userId,
) {
	const packageId = testPluginPackageId();
	const installed = yield* installRevisionPackage(foldedPackage(packageId, "v1"), owner);
	const runs: Array<ReadonlyArray<Recorded>> = [];
	const recorded: Array<Recorded> = [];
	yield* Ref.set(yield* InstalledFold, (call) =>
		Effect.gen(function* () {
			expect(sandboxContextError(call.input, call.contextBytes)).toBeNull();
			const input = yield* Schema.decodeUnknownEffect(FoldInput)(call.input).pipe(Effect.orDie);
			const subjects = input.subjects.map(({ changes, subjectEntityId }) => ({
				changes,
				subjectEntityId,
			}));
			runs.push(subjects);
			recorded.push(...subjects);
			return {
				logs: [],
				error: null,
				status: "completed" as const,
				value: {
					subjects: yield* Effect.forEach(input.subjects, (subject) =>
						Effect.map(fold(subject), (output) => ({
							changes: [],
							relationships: [],
							...output,
							subjectEntityId: subject.subjectEntityId,
						})),
					),
				},
			};
		}),
	);
	const entities = yield* EntitiesRepository;
	const ids = yield* Effect.replicateEffect(
		Effect.map(randomUuid, (id) => EntityId.make(id)),
		count ?? 2,
	);
	const session = yield* DatabaseSession;
	yield* session.transaction(
		entities.insertMany(
			ids.map((id) => ({
				id,
				userId,
				name: id,
				properties: {},
				populatedAt: null,
				scope: "user" as const,
				entitySchemaPluginId: installed.pluginId,
				entitySchemaSlug: EntitySchemaSlug.make("folded-entity"),
			})),
		),
	);
	const [first, second] = ids;
	assert(first !== undefined && second !== undefined);
	return { ids, runs, first, second, recorded, installed, packageId };
});

const write = <A, E, R>(work: (transaction: WriteTransaction) => Effect.Effect<A, E, R>) =>
	Effect.flatMap(EventMutations, (mutations) => mutations.transaction(work));

const replaySubject = (entityId: EntityId) =>
	Effect.flatMap(FoldMarks, (marks) =>
		write((transaction) => marks.markSubjects(transaction, [{ userId, entityId }])),
	);

const writer = (pluginId: string, apply: ApplyFoldChanges) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const folds = yield* Folds;
		return {
			apply,
			commit: (work) =>
				session.transaction(
					Effect.gen(function* () {
						const transaction = new WriteTransaction();
						const value = yield* work(transaction);
						const followUp = yield* folds.queue(transaction, {
							userId,
							pluginId: PluginId.make(pluginId),
						});
						return { value, followUp };
					}),
				),
		} satisfies FoldWriter;
	});

const queueEvents = Effect.fn(function* (
	pluginId: Effect.Success<ReturnType<typeof setup>>["installed"]["pluginId"],
	items: ReadonlyArray<{
		readonly value: string;
		readonly entityId: EntityId;
		readonly sessionEntityId?: EntityId;
	}>,
) {
	const events = yield* EventsRepository;
	const created = yield* Effect.forEach(items, (item) =>
		Effect.map(randomUuid, (id) => ({ ...item, id: EventId.make(id) })),
	);
	yield* write((transaction) =>
		events.createEvents(
			transaction,
			created.map(({ id, value, entityId, sessionEntityId }) => ({
				id,
				userId,
				entityId,
				sessionEntityId,
				eventSchemaName,
				propertiesSchema,
				properties: { value },
				eventSchemaPluginId: pluginId,
				eventSchemaSlug: EventSchemaSlug.make("changed"),
				occurredAt: DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z")),
			})),
		),
	);
	return created;
});

const createEvents = Effect.fn(function* (
	pluginId: Parameters<typeof queueEvents>[0],
	items: Parameters<typeof queueEvents>[1],
) {
	const created = yield* queueEvents(pluginId, items);
	yield* runFoldJob(
		pluginId,
		[...new Set(items.map(({ entityId, sessionEntityId }) => sessionEntityId ?? entityId))].sort(),
	);
	return created;
});

const createChanged = (
	pluginId: Effect.Success<ReturnType<typeof setup>>["installed"]["pluginId"],
	entityId: EntityId,
	values: ReadonlyArray<string>,
) =>
	createEvents(
		pluginId,
		values.map((value) => ({ value, entityId })),
	);

const derived = (subject: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({
					kind: tables.derivedValue.kind,
					value: tables.derivedValue.value,
					targetId: tables.derivedValue.targetId,
				})
				.from(tables.derivedValue)
				.where(
					and(
						eq(tables.derivedValue.userId, userId),
						eq(tables.derivedValue.subjectEntityId, subject),
					),
				)
				.orderBy(tables.derivedValue.kind, tables.derivedValue.targetId),
		),
	);

const subjectValue = (subject: string) =>
	Effect.map(derived(subject), (rows) => rows.find(({ kind }) => kind === "subject")?.value);

const Listing = Schema.Struct({ values: Schema.Array(Schema.String) });

const valueOf = (image: FoldEventImage) => {
	const { value } = image.properties;
	assert(typeof value === "string");
	return value;
};

/**
 * Keeps the sorted values of a subject's events and projects each event's value: incrementally from its
 * changes, or by reading every event on a replay, so both reach the same outputs.
 */
const listingFold =
	(session: DatabaseSession["Service"]): SubjectFold =>
	(subject) =>
		Effect.gen(function* () {
			if (subject.changes === null) {
				const rows = yield* session
					.run((db) =>
						db
							.select({ id: tables.event.id, properties: tables.event.properties })
							.from(tables.event)
							.where(eq(tables.event.entityId, subject.subjectEntityId)),
					)
					.pipe(Effect.orDie);
				return {
					value: { values: rows.map((row) => String(row.properties["value"])).sort() },
					events: rows.map((row) => ({
						eventId: row.id,
						properties: { value: row.properties["value"] },
					})),
				};
			}
			const values = [
				...Option.match(Schema.decodeUnknownOption(Listing)(subject.value), {
					onNone: () => [],
					onSome: (listing) => listing.values,
				}),
			];
			for (const { before } of subject.changes) {
				if (before) {
					values.splice(values.indexOf(valueOf(before)), 1);
				}
			}
			for (const { after } of subject.changes) {
				if (after) {
					values.push(valueOf(after));
				}
			}
			return {
				value: { values: values.sort() },
				events: subject.changes.flatMap(({ after }) =>
					after ? [{ eventId: after.id, properties: { value: after.properties["value"] } }] : [],
				),
			};
		});

const changeValue = (
	transaction: WriteTransaction,
	pluginId: string,
	eventId: EventId,
	value: null | string,
) =>
	Effect.gen(function* () {
		const events = yield* EventsRepository;
		const current = yield* events.getEventSnapshot({ userId, eventId });
		assert(current);
		const { revision, snapshot } = current;
		if (value === null) {
			yield* events.deletePreparedEvent(transaction, {
				userId,
				eventId,
				expectedRevision: revision,
			});
			return;
		}
		yield* events.updatePreparedEvent(transaction, {
			userId,
			eventId,
			propertiesSchema,
			expectedRevision: revision,
			updatedAt: yield* DateTime.nowAsDate,
			draft: {
				sessionEntityId: null,
				properties: { value },
				entityId: snapshot.entityId,
				occurredAt: snapshot.occurredAt,
				eventSchemaPluginId: PluginId.make(pluginId),
				entitySchemaPluginId: PluginId.make(pluginId),
				eventSchemaSlug: EventSchemaSlug.make("changed"),
				entitySchemaSlug: EntitySchemaSlug.make("folded-entity"),
			},
		});
	});

const createValues = (
	transaction: WriteTransaction,
	pluginId: string,
	entityId: EntityId,
	values: ReadonlyArray<string>,
) =>
	Effect.gen(function* () {
		const events = yield* EventsRepository;
		const ids = yield* Effect.forEach(values, () =>
			Effect.map(randomUuid, (id) => EventId.make(id)),
		);
		yield* events.createEvents(
			transaction,
			values.map((value, index) => ({
				userId,
				entityId,
				eventSchemaName,
				propertiesSchema,
				properties: { value },
				eventSchemaPluginId: pluginId,
				id: ids[index] ?? EventId.make(value),
				eventSchemaSlug: EventSchemaSlug.make("changed"),
				occurredAt: DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z")),
			})),
		);
		return ids;
	});

const subjectState = (entityId: EntityId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ status: tables.derivedValue.status, replay: tables.derivedValue.replay })
				.from(tables.derivedValue)
				.where(
					and(
						eq(tables.derivedValue.userId, userId),
						eq(tables.derivedValue.kind, "subject"),
						eq(tables.derivedValue.targetId, entityId),
					),
				),
		),
	);

const storedChanges = (entityId: EntityId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ eventId: tables.derivedChange.eventId })
				.from(tables.derivedChange)
				.where(eq(tables.derivedChange.subjectEntityId, entityId)),
		),
	);

const foldJobs = (pluginId: string, entityIds: ReadonlyArray<EntityId>) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ id: tables.job.id })
				.from(tables.job)
				.where(
					and(
						eq(tables.job.kind, "fold"),
						eq(tables.job.key, `${userId}:${pluginId}:${entityIds.join(",")}`),
					),
				),
		),
	);

const refreshOf = (entityId: EntityId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db.execute<{ on: null | string; at: null | string }>(
				`select refresh_on::text as on, to_char(refresh_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
				from derived_value where user_id = '${userId}' and kind = 'subject' and target_id = '${entityId}'`,
				"objects",
			),
		),
	);

const setReportingTimeZone = (timeZone: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db.execute(
				`update "user" set preferences = preferences || '{"reportingTimeZone": "${timeZone}"}' where id = '${userId}'`,
			),
		),
	);

const claimOrder = Effect.flatMap(DatabaseSession, (session) =>
	session.run((db) =>
		db.execute<{ key: string; priority: number }>(
			`select key, priority from job where kind = 'fold' and status = 'queued' order by priority, run_at, id`,
			"objects",
		),
	),
);

const linkKeys = (relationshipId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db.execute<{ slug: null | string; sort: null | string; filter: null | string }>(
				`select target_schema_slug as slug, filter_key as filter,
					to_char(sort_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as sort
				from derived_value where user_id = '${userId}' and kind = 'relationship' and target_id = '${relationshipId}'`,
				"objects",
			),
		),
	);

const insertLink = (pluginId: string, sourceEntityId: EntityId, targetEntityId: EntityId) =>
	Effect.gen(function* () {
		const id = yield* randomUuid;
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db
				.insert(tables.relationship)
				.values({
					id,
					userId,
					sourceEntityId,
					targetEntityId,
					relationshipSchemaPluginId: pluginId,
					relationshipSchemaSlug: "folded-link",
				}),
		);
		return id;
	});

const rollupRows = (subject: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db.execute<{
				at: null | string;
				day: null | string;
				kind: null | string;
				item: null | string;
				amount: null | number;
				occurrences: null | number;
			}>(
				`select dimension1 as kind, dimension2 as item, measure1 as amount, measure2 as occurrences,
					to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
					to_char(day at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as day
				from derived_rollup where user_id = '${userId}' and subject_entity_id = '${subject}'
				order by dimension1`,
				"objects",
			),
		),
	);

const rollupFold =
	(
		session: DatabaseSession["Service"],
		rollups: ReadonlyMap<string, Readonly<Record<string, FoldRollupRow>>>,
	): SubjectFold =>
	(subject) =>
		Effect.map(listingFold(session)(subject), (output) => ({
			...output,
			rollups: Object.fromEntries([
				...(subject.changes ?? []).flatMap(({ after, before }) =>
					before && !after ? [[before.id, {}] as const] : [],
				),
				...output.events.map(
					(event) => [event.eventId, rollups.get(String(event.properties.value)) ?? {}] as const,
				),
			]),
		}));

const rebuildMarker = Effect.flatMap(DatabaseSession, (session) =>
	session.run((db) =>
		db
			.select({ status: tables.derivedRebuild.status, revision: tables.derivedRebuild.revision })
			.from(tables.derivedRebuild)
			.where(eq(tables.derivedRebuild.userId, userId)),
	),
);

const recordInstallSignature = (pluginId: string, owner: UserId = userId) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const marks = yield* FoldMarks;
		yield* session.transaction(
			marks.queueRevisionReplay({ userId: owner, pluginId: PluginId.make(pluginId) }),
		);
		yield* session.run((db) =>
			db
				.delete(tables.derivedRebuild)
				.where(
					and(
						eq(tables.derivedRebuild.userId, owner),
						eq(tables.derivedRebuild.pluginId, pluginId),
					),
				),
		);
		yield* session.run((db) =>
			db
				.delete(tables.job)
				.where(
					and(eq(tables.job.kind, "fold-rebuild"), eq(tables.job.key, `${owner}:${pluginId}`)),
				),
		);
	});

const runRebuildJob = (pluginId: PluginId, attempt = 1, id = "fold-rebuild-job") =>
	Effect.gen(function* () {
		const handler = (yield* JobHandlers).get("fold-rebuild");
		assert(handler);
		return yield* handler.run({ userId, pluginId }, { id, attempt, final: false });
	});

/** Moves the rebuild's queued job to `status`, as the worker does, and returns its ID. */
const settleRebuildJob = (pluginId: PluginId, status: "failed" | "running") =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const [row] = yield* session.run((db) =>
			db.execute<{ id: string }>(
				`update job set status = '${status}' where kind = 'fold-rebuild'
				and key = '${userId}:${pluginId}' and status = 'queued' returning id`,
				"objects",
			),
		);
		assert(row);
		return row.id;
	});

const changeShape = (changes: null | undefined | ReadonlyArray<FoldEventChange>) =>
	(changes ?? [])
		.map(({ after, before }) => [
			before ? valueOf(before) : null,
			after ? valueOf(after) : null,
			before?.revision ?? null,
			after?.revision ?? null,
		])
		.sort((left, right) => compareCodeUnits(JSON.stringify(left), JSON.stringify(right)));

layer(testLayer)((test) => {
	test.effect(
		"replays a new subject, then passes before and after images and applies outputs as a patch",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const { first, second, recorded, installed } = yield* setup();
					const events = yield* EventsRepository;
					const create =
						(eventId: EventId, entityId: EntityId, value: string) =>
						(transaction: WriteTransaction) =>
							events.createEvents(transaction, [
								{
									userId,
									entityId,
									id: eventId,
									eventSchemaName,
									propertiesSchema,
									properties: { value },
									eventSchemaPluginId: installed.pluginId,
									eventSchemaSlug: EventSchemaSlug.make("changed"),
									occurredAt: DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z")),
								},
							]);
					const kept = EventId.make(yield* randomUuid);
					const moved = EventId.make(yield* randomUuid);
					yield* write(create(kept, first, "kept"));
					yield* runFoldJob(installed.pluginId, [first]);
					expect(recorded.at(-1)).toEqual({ changes: null, subjectEntityId: first });
					yield* write(create(moved, first, "moved"));
					yield* runFoldJob(installed.pluginId, [first]);
					expect(recorded.at(-1)?.changes).toMatchObject([
						{ before: null, after: { id: moved, entityId: first, properties: { value: "moved" } } },
					]);
					expect(yield* derived(first)).toEqual([
						{ kind: "event", targetId: moved, value: { value: "moved" } },
						{ kind: "subject", targetId: first, value: { runs: 2 } },
					]);
					const updatedAt = yield* DateTime.nowAsDate;
					yield* write((transaction) =>
						events.updatePreparedEvent(transaction, {
							userId,
							updatedAt,
							eventId: moved,
							propertiesSchema,
							expectedRevision: 0,
							draft: {
								entityId: second,
								sessionEntityId: null,
								properties: { value: "arrived" },
								eventSchemaSlug: EventSchemaSlug.make("changed"),
								eventSchemaPluginId: PluginId.make(installed.pluginId),
								entitySchemaPluginId: PluginId.make(installed.pluginId),
								entitySchemaSlug: EntitySchemaSlug.make("folded-entity"),
								occurredAt: IsoUtcString.make("2026-01-02T00:00:00.000Z"),
							},
						}),
					);
					yield* runFoldJob(installed.pluginId, [first, second].sort());
					const runs = recorded.slice(-2);
					expect(
						runs.find(({ subjectEntityId }) => subjectEntityId === second)?.changes,
					).toBeNull();
					expect(
						runs.find(({ subjectEntityId }) => subjectEntityId === first)?.changes,
					).toMatchObject([{ after: null, before: { id: moved, properties: { value: "moved" } } }]);
					expect(yield* derived(first)).toEqual([
						{ kind: "subject", targetId: first, value: { runs: 3 } },
					]);
					yield* write((transaction) =>
						events.deletePreparedEvent(transaction, { userId, eventId: kept, expectedRevision: 0 }),
					);
					yield* runFoldJob(installed.pluginId, [first]);
					expect(recorded.at(-1)?.changes).toMatchObject([
						{ after: null, before: { id: kept, properties: { value: "kept" } } },
					]);
				}),
			),
		testTimeout,
	);

	test.effect(
		"queues a replay after an install only when the fold's script, event schemas or rollups change",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const { first, installed, packageId } = yield* setup();
					yield* recordInstallSignature(installed.pluginId);
					const events = yield* EventsRepository;
					const eventId = EventId.make(yield* randomUuid);
					yield* write((transaction) =>
						events.createEvents(transaction, [
							{
								userId,
								id: eventId,
								eventSchemaName,
								entityId: first,
								propertiesSchema,
								properties: { value: "one" },
								eventSchemaPluginId: installed.pluginId,
								eventSchemaSlug: EventSchemaSlug.make("changed"),
								occurredAt: DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z")),
							},
						]),
					);
					const session = yield* DatabaseSession;
					const marks = yield* FoldMarks;
					const replays = session.run((db) =>
						db
							.select({ id: tables.job.id })
							.from(tables.job)
							.where(eq(tables.job.kind, "fold-rebuild")),
					);
					const reinstall = (
						version: string,
						scriptHash: string,
						rollups?: ReadonlyArray<PluginFoldRollup>,
					) =>
						Effect.gen(function* () {
							const next = yield* installRevisionPackage(
								foldedPackage(packageId, version, scriptHash, undefined, rollups),
								userId,
							);
							yield* session.transaction(
								marks.queueRevisionReplay({ userId, pluginId: PluginId.make(next.pluginId) }),
							);
							return next;
						});
					yield* reinstall("v2", "fold");
					expect(yield* replays).toEqual([]);
					yield* reinstall("v3", "fold", [
						{ ...activityRollup, measures: activityRollup.measures.toReversed() },
					]);
					expect(yield* replays).toHaveLength(1);
					yield* session.run((db) =>
						db.delete(tables.job).where(eq(tables.job.kind, "fold-rebuild")),
					);
					yield* reinstall("v4", "changed-fold");
					expect(yield* replays).toHaveLength(1);
				}),
			),
		testTimeout,
	);

	test.effect(
		"passes back a stored value larger than the general script context, incrementally and on replay",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const pad = "x".repeat(SANDBOX_LIMITS.execution.contextBytes);
					const { first, recorded, installed } = yield* setup((subject) =>
						Effect.map(countingFold(subject), (output) => ({
							...output,
							value: { pad, runs: runsOf(subject) + 1 },
						})),
					);
					yield* createChanged(installed.pluginId, first, ["one"]);
					yield* createChanged(installed.pluginId, first, ["two"]);
					yield* replaySubject(first);
					yield* createChanged(installed.pluginId, first, ["three"]);
					expect(recorded.map(({ changes }) => changes?.length ?? null)).toEqual([null, 1, null]);
					expect(yield* subjectValue(first)).toEqual({ pad, runs: 3 });
				}),
			),
		testTimeout,
	);

	test.effect(
		"degrades a change list that does not fit the fold input to a full replay with the same outputs",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const { first, recorded, installed } = yield* setup((subject) =>
						Effect.gen(function* () {
							const output = yield* countingFold(subject);
							if (subject.changes !== null) {
								return output;
							}
							const rows = yield* session
								.run((db) =>
									db
										.select({ id: tables.event.id, properties: tables.event.properties })
										.from(tables.event)
										.where(eq(tables.event.entityId, subject.subjectEntityId)),
								)
								.pipe(Effect.orDie);
							return {
								...output,
								events: rows.map((row) => ({
									eventId: row.id,
									properties: { value: row.properties["value"] },
								})),
							};
						}),
					);
					const kept = yield* createChanged(installed.pluginId, first, ["kept"]);
					const bulk = yield* createChanged(
						installed.pluginId,
						first,
						Array.from({ length: 300 }, (_, index) => `${index}`.padEnd(4 * 1024, "x")),
					);
					expect(recorded.at(-1)?.changes).toBeNull();
					expect(
						Object.fromEntries(
							(yield* derived(first)).flatMap((row) =>
								row.kind === "event" ? [[row.targetId, row.value]] : [],
							),
						),
					).toEqual(Object.fromEntries([...kept, ...bulk].map(({ id, value }) => [id, { value }])));
					yield* createChanged(installed.pluginId, first, ["after"]);
					expect(recorded.at(-1)?.changes).toHaveLength(1);
				}),
			),
		testTimeout,
	);

	test.effect(
		"folds every subject a write changes in one run",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const { ids, runs, installed } = yield* setup(countingFold, 3);
					yield* createEvents(
						installed.pluginId,
						ids.map((entityId) => ({ entityId, value: "one" })),
					);
					yield* createEvents(
						installed.pluginId,
						ids.map((entityId) => ({ entityId, value: "two" })),
					);
					expect(runs.map((run) => run.map(({ changes }) => changes?.length ?? null))).toEqual([
						[null, null, null],
						[1, 1, 1],
					]);
					expect(runs[1]?.map(({ subjectEntityId }) => subjectEntityId)).toEqual([...ids].sort());
				}),
			),
		testTimeout,
	);

	test.effect(
		"splits subjects that exceed the input bound together into the fewest runs that fit",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const pad = "x".repeat(200 * 1024);
					const { ids, runs, installed } = yield* setup(
						(subject) =>
							Effect.map(countingFold(subject), (output) => ({
								...output,
								value: { pad, runs: runsOf(subject) + 1 },
							})),
						6,
					);
					yield* createEvents(
						installed.pluginId,
						ids.map((entityId) => ({ entityId, value: "one" })),
					);
					yield* createEvents(
						installed.pluginId,
						ids.map((entityId) => ({ entityId, value: "two" })),
					);
					expect(runs.map((run) => run.length)).toEqual([6, 5, 1]);
					expect(
						runs
							.slice(1)
							.flat()
							.map(({ changes }) => changes?.length),
					).toEqual(ids.map(() => 1));
				}),
			),
		testTimeout,
	);

	test.effect(
		"keeps a write whose fold fails validation and leaves every subject of the run pending for its job",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const invalid = new Set<string>();
					const { first, second, installed } = yield* setup((subject) =>
						Effect.map(countingFold(subject), (output) =>
							invalid.has(subject.subjectEntityId)
								? {
										...output,
										events: output.events.map(({ eventId }) => ({
											eventId,
											properties: { value: 5 },
										})),
									}
								: output,
						),
					);
					const both = (value: string) => [
						{ value, entityId: first },
						{ value, entityId: second },
					];
					yield* createEvents(installed.pluginId, both("one"));
					invalid.add(second);
					const events = yield* EventsRepository;
					for (const { id } of yield* queueEvents(installed.pluginId, both("two"))) {
						expect(yield* events.getEventSnapshot({ userId, eventId: id })).not.toBeNull();
					}
					expect(yield* derived(first)).toEqual([
						{ kind: "subject", targetId: first, value: { runs: 1 } },
					]);
					yield* runFoldJob(installed.pluginId, [first, second].sort());
					const pending = [{ replay: false, status: "pending" as const }];
					expect(yield* subjectState(first)).toEqual(pending);
					expect(yield* subjectState(second)).toEqual(pending);
					expect(yield* foldJobs(installed.pluginId, [first, second].sort())).toHaveLength(1);
				}),
			),
		testTimeout,
	);

	test.effect(
		"applies the changes a run asks for and folds every subject they changed in one further run",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const eventId = EventId.make(yield* randomUuid);
					const { ids, runs, installed } = yield* setup(
						(subject) =>
							Effect.map(countingFold(subject), (output) => ({
								...output,
								changes:
									runsOf(subject) === 0
										? [{ eventId, kind: "delete", itemIdentity: subject.subjectEntityId }]
										: [],
							})),
						3,
					);
					const marks = yield* FoldMarks;
					const sorted = [...ids].sort();
					yield* write((transaction) =>
						marks.markSubjects(
							transaction,
							sorted.map((entityId) => ({ userId, entityId })),
						),
					);
					const applied: Array<string> = [];
					const written = yield* (yield* Folds).fold(
						{ userId, entityIds: sorted, pluginId: PluginId.make(installed.pluginId) },
						yield* writer(installed.pluginId, (transaction, input) => {
							const subjects = input.changes.map((change) => change.itemIdentity);
							applied.push(...subjects);
							return marks.markSubjects(
								transaction,
								subjects.map((entityId) => ({ userId, entityId: EntityId.make(entityId) })),
							);
						}),
					);
					expect(written).toBe(true);
					expect(runs.map((run) => run.map(({ subjectEntityId }) => subjectEntityId))).toEqual([
						sorted,
						sorted,
					]);
					expect(applied.sort()).toEqual(sorted);
				}),
			),
		testTimeout,
	);

	test.effect(
		"marks a subject failed when it asks for changes again after the same fold wrote it",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const eventId = EventId.make(yield* randomUuid);
					const { runs, first, installed } = yield* setup((subject) =>
						Effect.map(countingFold(subject), (output) => ({
							...output,
							changes: [{ eventId, kind: "delete", itemIdentity: subject.subjectEntityId }],
						})),
					);
					const marks = yield* FoldMarks;
					const refold = (transaction: WriteTransaction) =>
						marks.markSubjects(transaction, [{ userId, entityId: first }]);
					yield* write(refold);
					assertExitFails(
						yield* Effect.exit(
							(yield* Folds).fold(
								{ userId, entityIds: [first], pluginId: PluginId.make(installed.pluginId) },
								yield* writer(installed.pluginId, refold),
							),
						),
						new DbError({ message: "Fold kept changing its own events" }),
					);
					expect(runs).toHaveLength(2);
					expect(yield* subjectValue(first)).toEqual({ runs: 1 });
					expect(yield* subjectState(first)).toEqual([{ replay: true, status: "failed" }]);
				}),
			),
		testTimeout,
	);

	test.effect(
		"queues a rebuild's subjects as one fold job whose replay folds them in one run",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const { ids, runs, installed } = yield* setup(countingFold, 3);
					yield* createEvents(
						installed.pluginId,
						ids.map((entityId) => ({ entityId, value: "one" })),
					);
					yield* (yield* Folds.make).rebuild({
						userId,
						pluginId: PluginId.make(installed.pluginId),
					});
					const sorted = [...ids].sort();
					const session = yield* DatabaseSession;
					expect(
						yield* session.run((db) =>
							db
								.select({ payload: tables.job.payload })
								.from(tables.job)
								.where(
									and(
										eq(tables.job.kind, "fold"),
										eq(tables.job.key, `${userId}:${installed.pluginId}:${sorted.join(",")}`),
									),
								),
						),
					).toEqual([{ payload: { userId, entityIds: sorted, pluginId: installed.pluginId } }]);
					yield* runFoldJob(installed.pluginId, sorted);
					expect(runs.at(-1)).toEqual(
						sorted.map((subjectEntityId) => ({ changes: null, subjectEntityId })),
					);
				}),
			),
		testTimeout,
	);

	test.effect(
		"matches a full replay when folding a pending change list",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const { first, recorded, installed } = yield* setup(listingFold(session));
					const { pluginId } = installed;
					const [, changed, removed] = yield* write((transaction) =>
						createValues(transaction, pluginId, first, ["kept", "changed", "removed"]),
					);
					assert(changed && removed);
					yield* runFoldJob(pluginId, [first]);
					yield* write((transaction) =>
						Effect.gen(function* () {
							yield* changeValue(transaction, pluginId, changed, "edited");
							yield* changeValue(transaction, pluginId, removed, null);
						}),
					);
					yield* write((transaction) => createValues(transaction, pluginId, first, ["added"]));
					expect(yield* foldJobs(installed.pluginId, [first])).toHaveLength(1);
					expect(yield* subjectState(first)).toEqual([{ replay: false, status: "pending" }]);
					yield* runFoldJob(installed.pluginId, [first]);
					expect(changeShape(recorded.at(-1)?.changes)).toEqual([
						["changed", "edited", 0, 1],
						["removed", null, 0, null],
						[null, "added", null, 0],
					]);
					expect(yield* storedChanges(first)).toEqual([]);
					expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
					const incremental = yield* derived(first);
					const marks = yield* FoldMarks;
					yield* write((transaction) =>
						marks.markSubjects(transaction, [{ userId, entityId: first }]),
					);
					yield* runFoldJob(pluginId, [first]);
					expect(recorded.at(-1)?.changes).toBeNull();
					expect(yield* derived(first)).toEqual(incremental);
					expect(incremental.find(({ kind }) => kind === "subject")?.value).toEqual({
						values: ["added", "edited", "kept"],
					});
				}),
			),
		testTimeout,
	);

	test.effect(
		"coalesces separate writes into the same change list as one commit",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const { first, second, recorded, installed } = yield* setup(listingFold(session));
					const { pluginId } = installed;
					const seeded = yield* Effect.forEach([first, second], (entityId) =>
						createChanged(pluginId, entityId, ["a", "b"]).pipe(
							Effect.map((items) => items.map(({ id }) => id)),
						),
					);
					const writes = ([a, b]: ReadonlyArray<EventId>, entityId: EntityId) => {
						assert(a && b);
						return [
							(transaction: WriteTransaction) =>
								Effect.gen(function* () {
									yield* changeValue(transaction, pluginId, a, "a2");
									yield* createValues(transaction, pluginId, entityId, ["c"]);
								}),
							(transaction: WriteTransaction) =>
								Effect.gen(function* () {
									yield* changeValue(transaction, pluginId, a, "a3");
									yield* changeValue(transaction, pluginId, b, null);
								}),
						] as const;
					};
					const [firstIds = [], secondIds = []] = seeded;
					const [one, two] = writes(firstIds, first);
					yield* write(one);
					yield* write(two);
					const [inlineOne, inlineTwo] = writes(secondIds, second);
					yield* write((transaction) =>
						Effect.andThen(inlineOne(transaction), inlineTwo(transaction)),
					);
					yield* runFoldJob(pluginId, [second]);
					const committed = recorded.at(-1);
					expect(committed?.subjectEntityId).toBe(second);
					expect(yield* foldJobs(installed.pluginId, [first])).toHaveLength(1);
					yield* runFoldJob(installed.pluginId, [first]);
					const job = recorded.at(-1);
					expect(job?.subjectEntityId).toBe(first);
					expect(changeShape(job?.changes)).toEqual(changeShape(committed?.changes));
					expect(changeShape(job?.changes)).toEqual([
						["a", "a3", 0, 2],
						["b", null, 0, null],
						[null, "c", null, 0],
					]);
					expect(yield* subjectValue(first)).toEqual(yield* subjectValue(second));
				}),
			),
		testTimeout,
	);

	test.effect(
		"admits an immediately due job with the source write and folds only when the job runs",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const { runs, first, installed } = yield* setup();
					const [event] = yield* queueEvents(installed.pluginId, [
						{ value: "one", entityId: first },
					]);
					assert(event);
					const events = yield* EventsRepository;
					expect(yield* events.getEventSnapshot({ userId, eventId: event.id })).not.toBeNull();
					expect(runs).toEqual([]);
					expect(yield* subjectState(first)).toEqual([{ replay: true, status: "pending" }]);
					expect(yield* dueFoldJobs(installed.pluginId, first)).toEqual([{ due: true }]);
					yield* runFoldJob(installed.pluginId, [first]);
					expect(runs).toHaveLength(1);
					expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
				}),
			),
		testTimeout,
	);

	test.effect(
		"keeps evidence of a calculated event deletion until replay records the correction",
		() =>
			Effect.gen(function* () {
				const { first, installed } = yield* setup();
				const { pluginId } = installed;
				const backup = yield* BackupExportRepository.make;
				const unsettled = backup.hasUnsettledCalculatedEvents(userId);
				const [event] = yield* queueEvents(pluginId, [{ entityId: first, value: "calculated" }]);
				assert(event);
				expect(yield* unsettled).toBe(false);

				yield* write((transaction) => changeValue(transaction, pluginId, event.id, null));
				expect(yield* subjectState(first)).toEqual([{ replay: true, status: "pending" }]);
				expect(yield* unsettled).toBe(true);

				yield* runFoldJob(pluginId, [first]);
				expect(yield* unsettled).toBe(false);

				const [replacement] = yield* queueEvents(pluginId, [
					{ entityId: first, value: "calculated again" },
				]);
				assert(replacement);
				yield* write((transaction) => changeValue(transaction, pluginId, replacement.id, null));
				expect(yield* unsettled).toBe(true);
				yield* runFoldJob(pluginId, [first]);
				expect(yield* unsettled).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"waits to export restored fold evidence until replay can carry it into the next archive",
		() =>
			Effect.gen(function* () {
				const { first, second, installed } = yield* setup((subject) =>
					Effect.map(countingFold(subject), (output) => ({
						...output,
						value: subject.absorbed[0]?.value ?? output.value,
					})),
				);
				const pluginId = PluginId.make(installed.pluginId);
				const session = yield* DatabaseSession;
				const backup = yield* BackupExportRepository.make;
				const unsettled = backup.hasUnsettledCalculatedEvents(userId);
				yield* queueEvents(installed.pluginId, [{ entityId: second, value: "pending" }]);
				expect(yield* unsettled).toBe(false);
				const folds = yield* Folds;
				const pending = yield* folds.pendingRevisions(userId, pluginId, [second]);
				yield* session.transaction(folds.failed(userId, pluginId, pending));
				expect(yield* subjectState(second)).toEqual([{ replay: true, status: "failed" }]);
				expect(yield* unsettled).toBe(false);

				const events = yield* EventsRepository;
				const marks = yield* FoldMarks;
				const eventId = yield* randomUuid;
				const value = { runs: 7 };
				yield* session.transaction(
					Effect.gen(function* () {
						yield* events.insertMany([
							{
								userId,
								id: eventId,
								entityId: first,
								sessionEntityId: null,
								eventSchemaSlug: "changed",
								eventSchemaPluginId: pluginId,
								properties: { value: "restored" },
								occurredAt: DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z")),
							},
						]);
						yield* marks.insertMany([
							{
								userId,
								pluginId,
								targetId: first,
								kind: "absorbed",
								subjectEntityId: first,
								value: { value, ids: { archived: first } },
							},
						]);
						yield* marks.queueRebuilds([{ userId, pluginId }]);
					}),
				);
				expect(yield* subjectState(first)).toEqual([]);
				expect(yield* storedChanges(first)).toEqual([]);
				expect(yield* unsettled).toBe(true);

				yield* runRebuildJob(pluginId);
				expect(yield* unsettled).toBe(true);
				yield* runFoldJob(pluginId, [first]);
				expect(yield* unsettled).toBe(false);
				const exported = yield* backup.listFoldValues(userId, {
					limit: 1,
					after: { pluginId: "", entityId: first },
				});
				expect(exported).toEqual([{ value, pluginId, entityId: first }]);
			}),
		testTimeout,
	);

	test.effect(
		"writes a fold's result when a write lands during its run, keeps the changes it did not read and replays next",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const listing = listingFold(session);
					const during = yield* Ref.make<Effect.Effect<void>>(Effect.void);
					const { first, recorded, installed } = yield* setup((subject) =>
						Effect.andThen(Effect.flatten(Ref.getAndSet(during, Effect.void)), listing(subject)),
					);
					const { pluginId } = installed;
					const services = yield* Effect.context<
						EventMutations | EventsRepository | SecureRandom.SecureRandom
					>();
					const [, two] = yield* write((transaction) =>
						createValues(transaction, pluginId, first, ["one", "two"]),
					);
					assert(two);
					yield* runFoldJob(pluginId, [first]);
					yield* write((transaction) => changeValue(transaction, pluginId, two, "two-b"));
					yield* Ref.set(
						during,
						write((transaction) =>
							Effect.andThen(
								changeValue(transaction, pluginId, two, "two-c"),
								createValues(transaction, pluginId, first, ["three"]),
							),
						).pipe(Effect.asVoid, Effect.provideContext(services), Effect.orDie),
					);
					yield* runFoldJob(installed.pluginId, [first]);
					expect(changeShape(recorded.at(-1)?.changes)).toEqual([["two", "two-b", 0, 1]]);
					expect(yield* subjectValue(first)).toEqual({ values: ["one", "two-b"] });
					expect(yield* subjectState(first)).toEqual([{ replay: true, status: "pending" }]);
					expect(yield* storedChanges(first)).toHaveLength(2);
					yield* runFoldJob(installed.pluginId, [first]);
					expect(recorded.at(-1)?.changes).toBeNull();
					expect(yield* subjectValue(first)).toEqual({ values: ["one", "three", "two-c"] });
					expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
					expect(yield* storedChanges(first)).toEqual([]);
				}),
			),
		testTimeout,
	);

	test.effect(
		"lets a subject ask for changes again when another write marked it after the fold wrote it",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const eventId = EventId.make(yield* randomUuid);
					const { runs, first, installed } = yield* setup((subject) =>
						Effect.map(countingFold(subject), (output) => ({
							...output,
							changes: (subject.changes ?? []).some(
								({ after }) => after?.properties["value"] === "trigger",
							)
								? [{ eventId, kind: "delete", itemIdentity: subject.subjectEntityId }]
								: [],
						})),
					);
					const { pluginId } = installed;
					const services = yield* Effect.context<
						EventMutations | EventsRepository | SecureRandom.SecureRandom
					>();
					const marks = yield* FoldMarks;
					yield* createChanged(pluginId, first, ["one"]);
					yield* write((transaction) => createValues(transaction, pluginId, first, ["trigger"]));
					const refold = yield* writer(installed.pluginId, (transaction) =>
						marks.markRefolds(transaction, [{ userId, entityId: first }]),
					);
					const interfering = yield* Ref.make(true);
					const interfered: FoldWriter = {
						...refold,
						commit: (work) =>
							Effect.tap(refold.commit(work), () =>
								Effect.flatMap(Ref.getAndSet(interfering, false), (interfere) =>
									interfere
										? write((transaction) =>
												createValues(transaction, pluginId, first, ["trigger"]),
											).pipe(Effect.asVoid, Effect.provideContext(services), Effect.orDie)
										: Effect.void,
								),
							),
					};
					const folded = runs.length;
					expect(
						yield* (yield* Folds).fold(
							{ userId, entityIds: [first], pluginId: PluginId.make(installed.pluginId) },
							interfered,
						),
					).toBe(true);
					expect(runs).toHaveLength(folded + 3);
					expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
				}),
			),
		testTimeout,
	);

	test.effect(
		"lets one of two folds that read a subject together write it and reruns the other from the new state",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const listing = listingFold(session);
					const during = yield* Ref.make<Effect.Effect<void>>(Effect.void);
					const { runs, first, installed } = yield* setup((subject) =>
						Effect.andThen(Effect.flatten(Ref.getAndSet(during, Effect.void)), listing(subject)),
					);
					const { pluginId } = installed;
					const services = yield* Effect.context<
						JobHandlers | EventMutations | EventsRepository | SecureRandom.SecureRandom
					>();
					yield* createChanged(pluginId, first, ["one"]);
					yield* write((transaction) => createValues(transaction, pluginId, first, ["two"]));
					yield* Ref.set(
						during,
						createChanged(pluginId, first, ["three"]).pipe(
							Effect.asVoid,
							Effect.provideContext(services),
							Effect.orDie,
						),
					);
					const folded = runs.length;
					yield* runFoldJob(installed.pluginId, [first]);
					expect(runs).toHaveLength(folded + 2);
					expect(yield* subjectValue(first)).toEqual({ values: ["one", "three", "two"] });
					expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
					expect(yield* storedChanges(first)).toEqual([]);
				}),
			),
		testTimeout,
	);

	test.effect(
		"queues each subject of a failed job alone, keeping each one's pending or failed status",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const invalid = new Set<string>();
					const { first, second, installed } = yield* setup((subject) =>
						Effect.map(countingFold(subject), (output) =>
							invalid.has(subject.subjectEntityId)
								? {
										...output,
										events: output.events.map(({ eventId }) => ({
											eventId,
											properties: { value: 5 },
										})),
									}
								: output,
						),
					);
					const both = (value: string) => [
						{ value, entityId: first },
						{ value, entityId: second },
					];
					yield* createEvents(installed.pluginId, both("one"));
					invalid.add(second);
					const events = yield* EventsRepository;
					yield* write((transaction) =>
						Effect.gen(function* () {
							for (const { value, entityId } of both("two")) {
								yield* events.createEvents(transaction, [
									{
										userId,
										entityId,
										eventSchemaName,
										propertiesSchema,
										properties: { value },
										id: EventId.make(yield* randomUuid),
										eventSchemaPluginId: installed.pluginId,
										eventSchemaSlug: EventSchemaSlug.make("changed"),
										occurredAt: DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z")),
									},
								]);
							}
						}),
					);
					const sorted = [first, second].sort();
					expect(yield* foldJobs(installed.pluginId, sorted)).toHaveLength(1);
					yield* runFoldJob(installed.pluginId, sorted);
					expect(yield* foldJobs(installed.pluginId, [first])).toHaveLength(1);
					expect(yield* foldJobs(installed.pluginId, [second])).toHaveLength(1);
					const pending = [{ replay: false, status: "pending" as const }];
					expect(yield* subjectState(first)).toEqual(pending);
					expect(yield* subjectState(second)).toEqual(pending);
					yield* runFoldJob(installed.pluginId, [first]);
					expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
					expect(yield* Effect.exit(runFoldJob(installed.pluginId, [second]))).toMatchObject({
						_tag: "Failure",
					});
					expect(yield* subjectState(second)).toEqual(pending);
					expect(
						yield* Effect.exit(runFoldJob(installed.pluginId, [second], FoldJob.maxAttempts)),
					).toMatchObject({ _tag: "Failure" });
					expect(yield* subjectState(second)).toEqual([{ replay: true, status: "failed" }]);
					expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
				}),
			),
		testTimeout,
	);

	test.effect(
		"leaves a newer subject revision pending when a running job's last attempt fails",
		() =>
			Effect.gen(function* () {
				const during = yield* Ref.make<Effect.Effect<boolean>>(Effect.succeed(false));
				const { first, installed } = yield* setup((subject) =>
					Effect.gen(function* () {
						const invalid = yield* Effect.flatten(Ref.getAndSet(during, Effect.succeed(false)));
						const output = yield* countingFold(subject);
						return invalid
							? {
									...output,
									events: output.events.map(({ eventId }) => ({
										eventId,
										properties: { value: 5 },
									})),
								}
							: output;
					}),
				);
				const { pluginId } = installed;
				yield* createChanged(pluginId, first, ["one"]);
				const [event] = yield* queueEvents(pluginId, [{ value: "two", entityId: first }]);
				assert(event);
				const key = `${userId}:${pluginId}:${first}`;
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					db.update(tables.job).set({ status: "running" }).where(eq(tables.job.key, key)),
				);
				const services = yield* Effect.context<EventMutations | EventsRepository>();
				yield* Ref.set(
					during,
					write((transaction) => changeValue(transaction, pluginId, event.id, "updated")).pipe(
						Effect.as(true),
						Effect.provideContext(services),
						Effect.orDie,
					),
				);
				const attempt = runFoldJob(pluginId, [first], FoldJob.maxAttempts).pipe(
					Effect.catch((error) =>
						error instanceof DbError ? Effect.fail(error) : Effect.die(error),
					),
				);
				assertExitFails(
					yield* Effect.exit(attempt),
					new DbError({ message: "Fold returned invalid event properties" }),
				);
				expect(yield* subjectState(first)).toEqual([{ replay: false, status: "pending" }]);
				expect(yield* claimOrder).toContainEqual({ key, priority: 1 });
				yield* runFoldJob(pluginId, [first]);
				expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
				expect(yield* derived(first)).toContainEqual({
					kind: "event",
					targetId: event.id,
					value: { value: "updated" },
				});
			}),
		testTimeout,
	);
});

layer(testLayer)((test) => {
	test.effect(
		"stores a fold's refresh time in the user's reporting time zone and resolves it again in a new one",
		() =>
			Effect.gen(function* () {
				const refreshes = new Map<string, FoldRefresh>();
				const { first, second, installed } = yield* setup((subject) =>
					Effect.map(countingFold(subject), (output) => {
						const refresh = refreshes.get(subject.subjectEntityId);
						return refresh === undefined ? output : { ...output, refresh };
					}),
				);
				refreshes.set(first, { date: "2026-12-01" });
				refreshes.set(second, { instant: "2026-12-01T10:00:00.000Z" });
				yield* setReportingTimeZone("Asia/Kolkata");
				yield* createEvents(installed.pluginId, [
					{ value: "one", entityId: first },
					{ value: "two", entityId: second },
				]);
				expect(yield* refreshOf(first)).toEqual([
					{ on: "2026-12-01", at: "2026-11-30T18:30:00.000Z" },
				]);
				expect(yield* refreshOf(second)).toEqual([{ on: null, at: "2026-12-01T10:00:00.000Z" }]);

				const session = yield* DatabaseSession;
				const marks = yield* FoldMarks;
				yield* setReportingTimeZone("America/New_York");
				yield* session.transaction(
					marks.resolveTimeZone(userId, TimeZone.make("America/New_York")),
				);
				expect(yield* refreshOf(first)).toEqual([
					{ on: "2026-12-01", at: "2026-12-01T05:00:00.000Z" },
				]);
				expect(yield* refreshOf(second)).toEqual([{ on: null, at: "2026-12-01T10:00:00.000Z" }]);

				refreshes.delete(first);
				yield* createEvents(installed.pluginId, [{ value: "three", entityId: first }]);
				expect(yield* refreshOf(first)).toEqual([{ on: null, at: null }]);
			}),
		testTimeout,
	);
});

layer(testLayer)((test) => {
	test.effect(
		"queues the folds of subjects whose refresh time passed ahead of other fold jobs, with no change",
		() =>
			Effect.gen(function* () {
				const refreshed = new Set<string>();
				const { first, second, recorded, installed } = yield* setup((subject) =>
					Effect.map(countingFold(subject), (output) =>
						refreshed.has(subject.subjectEntityId) &&
						(subject.changes === null || subject.changes.length > 0)
							? { ...output, refresh: { instant: "1970-01-01T01:00:00.000Z" } }
							: output,
					),
				);
				refreshed.add(first);
				yield* createEvents(installed.pluginId, [
					{ value: "one", entityId: first },
					{ value: "one", entityId: second },
				]);
				const session = yield* DatabaseSession;
				const marks = yield* FoldMarks;
				const queue = session.transaction(marks.queueRefreshes(10));
				yield* TestClock.setTime(Date.parse("1970-01-01T00:59:59.999Z"));
				expect(yield* queue).toBe(0);

				yield* write((transaction) =>
					createValues(transaction, installed.pluginId, second, ["two"]),
				);
				yield* TestClock.setTime(Date.parse("1970-01-01T01:00:00.000Z"));
				expect(yield* queue).toBe(1);
				expect(yield* queue).toBe(0);
				expect(yield* refreshOf(first)).toEqual([{ on: null, at: null }]);
				expect(yield* subjectState(first)).toEqual([{ replay: false, status: "pending" }]);
				const [refresh, ...queued] = yield* claimOrder;
				expect(refresh).toEqual({ priority: 0, key: `${userId}:${installed.pluginId}:${first}` });
				expect(queued).toContainEqual({
					priority: 1,
					key: `${userId}:${installed.pluginId}:${second}`,
				});
				expect(queued.map(({ priority }) => priority)).toEqual(queued.map(() => 1));

				recorded.length = 0;
				yield* runFoldJob(installed.pluginId, [first]);
				expect(recorded).toEqual([{ changes: [], subjectEntityId: first }]);
				expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
				expect(yield* refreshOf(first)).toEqual([{ on: null, at: null }]);
				expect(yield* subjectValue(first)).toEqual({ runs: 2 });
			}),
		testTimeout,
	);

	test.effect(
		"refreshes the entities of a fold request with no change for every user who folded them",
		() =>
			Effect.gen(function* () {
				const { first, recorded, installed } = yield* setup();
				yield* createEvents(installed.pluginId, [{ value: "one", entityId: first }]);
				const session = yield* DatabaseSession;
				const marks = yield* FoldMarks;
				recorded.length = 0;
				yield* session.transaction(
					marks.request(
						{ userId: null, entityIds: [first], pluginId: PluginId.make(installed.pluginId) },
						new WriteTransaction(),
					),
				);
				yield* runFoldJob(installed.pluginId, [first]);
				expect(recorded).toEqual([{ changes: [], subjectEntityId: first }]);
			}),
		testTimeout,
	);

	test.effect(
		"replays a subject when an entity it or its events are on changes a property its fold reads, and only then",
		() =>
			Effect.gen(function* () {
				const { first, second, recorded, installed } = yield* setup();
				yield* createEvents(installed.pluginId, [{ value: "own", entityId: first }]);
				yield* createEvents(installed.pluginId, [
					{ value: "session", entityId: second, sessionEntityId: first },
				]);
				const entities = yield* EntitiesRepository;
				const update = (entityId: EntityId, properties: Record<string, string>) =>
					write((transaction) =>
						entities.updateEntity(transaction, {
							entityId,
							properties,
							name: "Renamed",
							populatedAt: null,
						}),
					);
				recorded.length = 0;
				yield* update(first, { name: "First" });
				yield* update(second, { name: "Second" });
				yield* runFoldJob(installed.pluginId, [first]);
				expect(recorded).toEqual([]);
				yield* update(second, { kind: "one", name: "Second" });
				yield* runFoldJob(installed.pluginId, [first]);
				yield* update(first, { kind: "two", name: "First" });
				yield* runFoldJob(installed.pluginId, [first]);
				expect(recorded).toEqual([
					{ changes: null, subjectEntityId: first },
					{ changes: null, subjectEntityId: first },
				]);
			}),
		testTimeout,
	);
});

layer(testLayer)((test) => {
	test.effect(
		"stores a link projection's filter and sort keys with each patch and replay, and under new keys after a rebuild",
		() =>
			Effect.gen(function* () {
				const links = new Map<string, ReadonlyArray<LinkProjected>>();
				const { first, second, installed, packageId } = yield* setup((subject) =>
					Effect.map(countingFold(subject), (output) => ({
						...output,
						relationships: links.get(subject.subjectEntityId) ?? [],
					})),
				);
				const link = yield* insertLink(installed.pluginId, first, second);
				const project = (properties: object) =>
					links.set(first, [{ properties, relationshipId: link }]);
				project({ state: "open", phase: "early", lastAt: "2026-01-02T00:00:00.000Z" });
				yield* createChanged(installed.pluginId, first, ["one"]);
				expect(yield* linkKeys(link)).toEqual([
					{ filter: "open", slug: "folded-link", sort: "2026-01-02T00:00:00.000Z" },
				]);
				project({ phase: "early", state: "closed", lastAt: "2026-01-03T05:30:00+05:30" });
				yield* createChanged(installed.pluginId, first, ["two"]);
				expect(yield* linkKeys(link)).toEqual([
					{ filter: "closed", slug: "folded-link", sort: "2026-01-03T00:00:00.000Z" },
				]);
				project({ phase: "late" });
				yield* replaySubject(first);
				yield* createChanged(installed.pluginId, first, ["three"]);
				expect(yield* linkKeys(link)).toEqual([{ sort: null, filter: null, slug: "folded-link" }]);

				const session = yield* DatabaseSession;
				const marks = yield* FoldMarks;
				const next = yield* installRevisionPackage(
					foldedPackage(packageId, "v2", "fold", { sort: "lastAt", filter: "phase" }),
					userId,
				);
				const pluginId = PluginId.make(next.pluginId);
				yield* session.transaction(marks.queueRevisionReplay({ userId, pluginId }));
				expect(yield* subjectState(first)).toEqual([{ replay: true, status: "pending" }]);
				yield* runRebuildJob(pluginId);
				yield* runFoldJob(installed.pluginId, [first]);
				expect(yield* linkKeys(link)).toEqual([
					{ sort: null, filter: "late", slug: "folded-link" },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"refolds a link's source when the link's properties change or it is deleted",
		() =>
			Effect.gen(function* () {
				const links = new Map<string, ReadonlyArray<LinkProjected>>();
				const { first, second, recorded, installed } = yield* setup((subject) =>
					Effect.map(countingFold(subject), (output) => ({
						...output,
						relationships: links.get(subject.subjectEntityId) ?? [],
					})),
				);
				const relationships = yield* RelationshipsRepository;
				const link = RelationshipId.make(yield* insertLink(installed.pluginId, first, second));
				links.set(first, [{ relationshipId: link, properties: { state: "open" } }]);
				yield* createChanged(installed.pluginId, first, ["one"]);
				expect(yield* linkKeys(link)).toEqual([
					{ sort: null, filter: "open", slug: "folded-link" },
				]);
				links.set(first, [{ relationshipId: link, properties: { state: "noted" } }]);
				recorded.length = 0;
				yield* write((transaction) =>
					relationships.updateRelationshipsById(transaction, [
						{ id: link, targetEntityId: second, properties: { notes: "Seen twice" } },
					]),
				);
				yield* runFoldJob(installed.pluginId, [first]);
				expect(recorded).toEqual([{ changes: [], subjectEntityId: first }]);
				expect(yield* linkKeys(link)).toEqual([
					{ sort: null, filter: "noted", slug: "folded-link" },
				]);
				links.set(first, []);
				recorded.length = 0;
				yield* write((transaction) => relationships.deleteRelationshipsById(transaction, [link]));
				yield* runFoldJob(installed.pluginId, [first]);
				expect(recorded).toEqual([{ changes: [], subjectEntityId: first }]);
				expect(yield* linkKeys(link)).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"refolds a collection's members when the collection is deleted",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const definitions = yield* DefinitionRepository.make.pipe(
					Effect.provideServiceEffect(DefinitionCatalog, DefinitionCatalog.make),
				);
				yield* session.transaction(definitions.replaceKernelDefinitions(kernelDefinitionSource()));
				yield* (yield* DefinitionCatalog).replaceKernel;
				const { first, recorded, installed } = yield* setup();
				const collection = EntityId.make(yield* randomUuid);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({ userId, name: "Shelf", id: collection, entitySchemaSlug: "collection" }),
				);
				const id = yield* randomUuid;
				yield* session.run((db) =>
					db
						.insert(tables.relationship)
						.values({
							id,
							userId,
							sourceEntityId: first,
							properties: { rank: 1 },
							targetEntityId: collection,
							relationshipSchemaPluginId: null,
							relationshipSchemaSlug: "member-of",
						}),
				);
				recorded.length = 0;
				const entities = yield* EntitiesRepository;
				yield* write((transaction) => entities.deleteByIds(transaction, [collection]));
				yield* runFoldJob(installed.pluginId, [first]);
				expect(recorded.map(({ subjectEntityId }) => subjectEntityId)).toEqual([first]);
			}),
		testTimeout,
	);

	test.effect(
		"leaves a pending subject row behind every path that queues a fold",
		() =>
			Effect.gen(function* () {
				const { ids, installed } = yield* setup(countingFold, 4);
				const [written, linked, requested, absorbed] = ids;
				assert(written && linked && requested && absorbed);
				const session = yield* DatabaseSession;
				const marks = yield* FoldMarks;
				yield* write((transaction) =>
					createValues(transaction, installed.pluginId, written, ["one"]),
				);
				yield* write((transaction) =>
					marks.markRefolds(transaction, [{ userId, entityId: linked }]),
				);
				yield* session.transaction(
					marks.request(
						{ userId, entityIds: [requested], pluginId: PluginId.make(installed.pluginId) },
						new WriteTransaction(),
					),
				);
				yield* write((transaction) =>
					marks.absorb(transaction, {
						userId,
						ids: new Map(),
						references: [{ from: written, into: absorbed }],
					}),
				);
				for (const entityId of ids) {
					expect(yield* subjectState(entityId)).toEqual([{ replay: true, status: "pending" }]);
				}
			}),
		testTimeout,
	);

	test.effect(
		"marks a rebuild's subjects pending, clears the outputs of subjects it no longer folds, and records the rebuild until its last page or until no attempt of it is left",
		() =>
			Effect.gen(function* () {
				const { first, installed } = yield* setup();
				const pluginId = PluginId.make(installed.pluginId);
				yield* createChanged(installed.pluginId, first, ["one"]);
				const session = yield* DatabaseSession;
				const unfolded = EntityId.make(yield* randomUuid);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({ userId, id: unfolded, name: "Unfolded", entitySchemaSlug: "unfolded" }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.derivedValue)
						.values(
							(["subject", "event", "relationship"] as const).map((kind) => ({
								kind,
								userId,
								pluginId,
								value: {},
								subjectEntityId: unfolded,
								targetId: kind === "subject" ? unfolded : `${kind}-output`,
							})),
						),
				);
				yield* session.run((db) =>
					db
						.insert(tables.derivedRollup)
						.values({
							userId,
							pluginId,
							rollup: "activity",
							dimension1: "stale",
							rowKey: "event-output",
							subjectEntityId: unfolded,
						}),
				);
				const marks = yield* FoldMarks;
				yield* session.transaction(marks.queueRebuilds([{ userId, pluginId }]));
				yield* session.transaction(marks.queueRebuilds([{ userId, pluginId }]));
				expect(yield* subjectState(first)).toEqual([{ replay: true, status: "pending" }]);
				expect(yield* subjectState(unfolded)).toEqual([{ replay: true, status: "pending" }]);
				expect(yield* rebuildMarker).toEqual([{ revision: 1, status: "pending" }]);

				yield* runRebuildJob(pluginId);
				expect(yield* rebuildMarker).toEqual([]);
				expect(yield* subjectState(unfolded)).toEqual([{ replay: true, status: "ready" }]);
				expect(yield* derived(unfolded)).toEqual([
					{ value: {}, kind: "subject", targetId: unfolded },
				]);
				expect(yield* rollupRows(unfolded)).toEqual([]);
				yield* runFoldJob(installed.pluginId, [first]);
				expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);

				yield* session.run((db) =>
					db.execute(`create function refuse_fold_jobs() returns trigger language plpgsql
						as $$ begin raise exception 'fold jobs are refused'; end $$`),
				);
				yield* session.run((db) =>
					db.execute(`create trigger refuse_fold_jobs before insert on job for each row
						when (new.kind = 'fold') execute function refuse_fold_jobs()`),
				);
				const fails = (attempt: number, id: string) =>
					Effect.map(Effect.exit(runRebuildJob(pluginId, attempt, id)), Exit.isFailure);
				const last = FoldRebuildJob.maxAttempts;
				yield* session.transaction(marks.queueRebuilds([{ userId, pluginId }]));
				const older = yield* settleRebuildJob(pluginId, "running");
				expect(yield* fails(1, older)).toBe(true);
				expect(yield* rebuildMarker).toEqual([{ revision: 0, status: "pending" }]);
				yield* session.transaction(marks.queueRebuilds([{ userId, pluginId }]));
				expect(yield* fails(last, older)).toBe(true);
				expect(yield* rebuildMarker).toEqual([{ revision: 1, status: "pending" }]);
				const failJob = (id: string) =>
					session.run((db) => db.execute(`update job set status = 'failed' where id = '${id}'`));
				yield* failJob(older);
				const newer = yield* settleRebuildJob(pluginId, "running");
				expect(yield* fails(last, newer)).toBe(true);
				expect(yield* rebuildMarker).toEqual([{ revision: 1, status: "failed" }]);
				yield* failJob(newer);

				yield* session.transaction(marks.queueRebuilds([{ userId, pluginId }]));
				yield* settleRebuildJob(pluginId, "failed");
				expect(yield* rebuildMarker).toEqual([{ revision: 2, status: "pending" }]);
				yield* session.transaction(marks.failRebuilds(null));
				expect(yield* rebuildMarker).toEqual([{ revision: 2, status: "failed" }]);
				yield* session.run((db) => db.execute("drop trigger refuse_fold_jobs on job"));
			}),
		testTimeout,
	);
});

layer(testLayer)((test) => {
	test.effect(
		"stores a subject's rollup rows by row key on their reporting day, replaced on replay, patched by the keys a fold returns and moved by a time-zone change",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const rollups = new Map<string, Readonly<Record<string, FoldRollupRow>>>();
				const { first, second, installed } = yield* setup(rollupFold(session, rollups));
				const row = (bucket: FoldRollupRow["bucket"], kind: string, occurrences: number) => ({
					activity: {
						bucket,
						measures: { occurrences, amount: occurrences / 2 },
						dimensions: { kind, item: kind === "timed" ? first : null },
					},
				});
				rollups.set("timed", row({ instant: "2026-03-01T19:00:00.000Z" }, "timed", 3));
				rollups.set("dated", row({ date: "2026-03-01" }, "dated", 2));
				rollups.set("undated", row(null, "undated", 1));
				const timed = {
					item: first,
					amount: 1.5,
					kind: "timed",
					occurrences: 3,
					at: "2026-03-01T19:00:00.000Z",
					day: "2026-03-02T00:00:00.000Z",
				};
				const dated = {
					at: null,
					amount: 1,
					item: null,
					kind: "dated",
					occurrences: 2,
					day: "2026-03-01T00:00:00.000Z",
				};
				const undated = {
					at: null,
					day: null,
					item: null,
					amount: 0.5,
					occurrences: 1,
					kind: "undated",
				};
				yield* setReportingTimeZone("Asia/Kolkata");
				const [timedEvent, datedEvent] = yield* createChanged(installed.pluginId, first, [
					"timed",
					"dated",
				]);
				assert(timedEvent && datedEvent);
				expect(yield* rollupRows(first)).toEqual([dated, timed]);

				yield* write((transaction) =>
					changeValue(transaction, installed.pluginId, timedEvent.id, "plain"),
				);
				yield* runFoldJob(installed.pluginId, [first]);
				expect(yield* rollupRows(first)).toEqual([dated]);
				yield* write((transaction) =>
					changeValue(transaction, installed.pluginId, timedEvent.id, "undated"),
				);
				yield* runFoldJob(installed.pluginId, [first]);
				expect(yield* rollupRows(first)).toEqual([dated, undated]);
				yield* write((transaction) =>
					changeValue(transaction, installed.pluginId, datedEvent.id, null),
				);
				yield* runFoldJob(installed.pluginId, [first]);
				expect(yield* rollupRows(first)).toEqual([undated]);

				yield* session.run((db) =>
					db.execute(`update derived_rollup set measure2 = 9 where subject_entity_id = '${first}'`),
				);
				yield* session.run((db) =>
					db.execute(`insert into derived_rollup (user_id, plugin_id, subject_entity_id, row_key, rollup)
						values ('${userId}', '${installed.pluginId}', '${first}', 'departed', 'activity')`),
				);
				yield* replaySubject(first);
				yield* createChanged(installed.pluginId, first, ["timed"]);
				expect(yield* rollupRows(first)).toEqual([timed, undated]);

				const repository = yield* AuthRepository.make;
				const settings = yield* UserSettingsService.make.pipe(
					Effect.provideService(
						AuthService,
						partialFake<AuthService["Service"]>({
							updateUserPreferences: (id: UserId, patch: UserPreferencesPatch) =>
								Effect.asVoid(repository.patchUserPreferences(id, patch)),
						}),
					),
				);
				yield* settings.updatePreferences(
					{
						id: userId,
						image: null,
						name: "Owner",
						email: "owner@example.test",
						preferences: defaultUserPreferences,
					},
					{ reportingTimeZone: TimeZone.make("America/New_York") },
				);
				expect(yield* rollupRows(first)).toEqual([
					{ ...timed, day: "2026-03-01T00:00:00.000Z" },
					undated,
				]);

				yield* createChanged(installed.pluginId, second, ["dated"]);
				yield* session.run((db) => db.execute(`delete from entity where id = '${first}'`));
				expect(yield* rollupRows(first)).toEqual([]);
				expect(yield* rollupRows(second)).toEqual([dated]);
			}),
		testTimeout,
	);

	test.effect(
		"fails a fold whose rollup row names an undeclared rollup or does not match its declaration",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const rollups = new Map<string, Readonly<Record<string, FoldRollupRow>>>();
				const { first, installed } = yield* setup(rollupFold(session, rollups));
				yield* write((transaction) =>
					createValues(transaction, installed.pluginId, first, ["counted"]),
				);
				const valid = {
					bucket: null,
					measures: { amount: null, occurrences: 1 },
					dimensions: { item: null, kind: "counted" },
				};
				const folds = yield* Folds;
				const fold = Effect.flatMap(
					writer(installed.pluginId, () => Effect.void),
					(folding) =>
						folds.fold(
							{ userId, entityIds: [first], pluginId: PluginId.make(installed.pluginId) },
							folding,
						),
				);
				for (const [slug, invalid] of [
					["other", valid],
					["activity", { ...valid, measures: { amount: 1 } }],
					["activity", { ...valid, dimensions: { ...valid.dimensions, extra: "x" } }],
					["activity", { ...valid, measures: { amount: 1, occurrences: -1 } }],
					["activity", { ...valid, measures: { amount: 1, occurrences: 1.5 } }],
					["activity", { ...valid, measures: { amount: 1, occurrences: null } }],
				] as const) {
					rollups.set("counted", { [slug]: invalid });
					assertExitFails(
						yield* Effect.exit(fold),
						new DbError({ message: `Fold returned an invalid ${slug} rollup row` }),
					);
				}
				rollups.set("counted", { activity: valid });
				expect(yield* fold).toBe(true);
				expect(yield* rollupRows(first)).toEqual([
					{ at: null, day: null, item: null, amount: null, occurrences: 1, kind: "counted" },
				]);
			}),
		testTimeout,
	);
});

const recipient = UserId.make("recipient");

/** The folded package with no fold and no projected relationships, so its fold signature is empty. */
const unfoldedPackage = (packageId: PluginPackageId, version: string) => {
	const plugin = foldedPackage(packageId, version);
	return {
		...plugin,
		manifest: {
			...plugin.manifest,
			folds: [],
			relationshipSchemas: plugin.manifest.relationshipSchemas.map(
				({ projection: _projection, ...schema }) => schema,
			),
		},
	};
};

const installFor = (pluginId: string, owner: UserId) =>
	Effect.gen(function* () {
		yield* (yield* DatabaseSession).transaction(installForUser({ pluginId, userId: owner }));
	});

const activate = (pluginId: string) =>
	Effect.gen(function* () {
		const activation = yield* PluginRevisionActivation;
		yield* (yield* DatabaseSession).transaction(activation.activated(pluginId));
	});

const runRevisionReplayJob = (pluginId: string) =>
	Effect.gen(function* () {
		const handler = (yield* JobHandlers).get("fold-revision-replay");
		assert(handler);
		return yield* handler.run(
			{ pluginId },
			{ attempt: 1, final: false, id: "fold-revision-replay-job" },
		);
	});

const queuedJobs = (kind: string, key: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ id: tables.job.id })
				.from(tables.job)
				.where(
					and(eq(tables.job.kind, kind), eq(tables.job.key, key), eq(tables.job.status, "queued")),
				),
		),
	);

const rebuildsOf = (pluginId: string, owner: UserId = userId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ status: tables.derivedRebuild.status })
				.from(tables.derivedRebuild)
				.where(
					and(
						eq(tables.derivedRebuild.userId, owner),
						eq(tables.derivedRebuild.pluginId, pluginId),
					),
				),
		),
	);

layer(testLayer)((test) => {
	test.effect(
		"replays an upgraded system plugin's folds for each ready installation, with or without folded values",
		() =>
			Effect.gen(function* () {
				const { first, second, installed, packageId } = yield* setup(countingFold, 2, null);
				yield* recordInstallSignature(installed.pluginId);
				yield* installFor(installed.pluginId, recipient);
				yield* createEvents(installed.pluginId, [
					{ value: "one", entityId: first },
					{ value: "two", entityId: second },
				]);

				const next = yield* installRevisionPackage(foldedPackage(packageId, "v2", "changed-fold"));
				yield* activate(next.pluginId);
				yield* runRevisionReplayJob(next.pluginId);
				expect(yield* rebuildsOf(next.pluginId)).toEqual([{ status: "pending" }]);
				expect(yield* rebuildsOf(next.pluginId, recipient)).toEqual([{ status: "pending" }]);
				expect(yield* queuedJobs("fold-rebuild", `${userId}:${next.pluginId}`)).toHaveLength(1);
				expect(yield* queuedJobs("fold-rebuild", `${recipient}:${next.pluginId}`)).toHaveLength(1);
				expect(yield* subjectState(first)).toEqual([{ replay: true, status: "pending" }]);
				expect(yield* subjectState(second)).toEqual([{ replay: true, status: "pending" }]);
			}),
		testTimeout,
	);

	test.effect(
		"replays nothing for an upgraded revision that keeps the fold signature",
		() =>
			Effect.gen(function* () {
				const { first, installed, packageId } = yield* setup(countingFold, 2, null);
				yield* recordInstallSignature(installed.pluginId);
				yield* createChanged(installed.pluginId, first, ["one"]);

				const next = yield* installRevisionPackage(foldedPackage(packageId, "v2"));
				yield* activate(next.pluginId);
				yield* runRevisionReplayJob(next.pluginId);
				expect(yield* rebuildsOf(next.pluginId)).toEqual([]);
				expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
			}),
		testTimeout,
	);

	test.effect(
		"settles a revision that drops its fold and replays nothing more on the next activation",
		() =>
			Effect.gen(function* () {
				const { first, installed, packageId } = yield* setup(countingFold, 2, null);
				yield* recordInstallSignature(installed.pluginId);
				yield* installFor(installed.pluginId, recipient);
				yield* createChanged(installed.pluginId, first, ["one"]);

				const next = yield* installRevisionPackage(unfoldedPackage(packageId, "v2"));
				const pluginId = PluginId.make(next.pluginId);
				yield* activate(pluginId);
				yield* runRevisionReplayJob(pluginId);
				expect(yield* rebuildsOf(pluginId)).toEqual([{ status: "pending" }]);
				expect(yield* rebuildsOf(pluginId, recipient)).toEqual([]);
				yield* runRebuildJob(pluginId);
				expect(yield* rebuildsOf(pluginId)).toEqual([]);
				expect(yield* subjectState(first)).toEqual([{ replay: true, status: "ready" }]);

				yield* activate(pluginId);
				yield* runRevisionReplayJob(pluginId);
				expect(yield* rebuildsOf(pluginId)).toEqual([]);
				expect(yield* rebuildsOf(pluginId, recipient)).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"replays a private package update's folds for its owner",
		() =>
			Effect.gen(function* () {
				const { first, installed, packageId } = yield* setup();
				yield* createChanged(installed.pluginId, first, ["one"]);

				const next = yield* installRevisionPackage(
					foldedPackage(packageId, "v2", "changed-fold"),
					userId,
				);
				yield* activate(next.pluginId);
				yield* runRevisionReplayJob(next.pluginId);
				expect(yield* rebuildsOf(next.pluginId)).toEqual([{ status: "pending" }]);
				expect(yield* subjectState(first)).toEqual([{ replay: true, status: "pending" }]);
			}),
		testTimeout,
	);

	test.effect(
		"shares one queued replay job between repeated activations",
		() =>
			Effect.gen(function* () {
				const { installed } = yield* setup();
				yield* activate(installed.pluginId);
				yield* activate(installed.pluginId);
				expect(yield* queuedJobs("fold-revision-replay", installed.pluginId)).toHaveLength(1);
			}),
		testTimeout,
	);

	test.effect(
		"skips an installation that is not ready",
		() =>
			Effect.gen(function* () {
				const { first, installed, packageId } = yield* setup();
				yield* createChanged(installed.pluginId, first, ["one"]);

				const next = yield* installRevisionPackage(
					foldedPackage(packageId, "v2", "changed-fold"),
					userId,
				);
				yield* (yield* DatabaseSession).run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ health: "installing" })
						.where(eq(tables.pluginInstallation.id, next.installation.id)),
				);
				yield* activate(next.pluginId);
				yield* runRevisionReplayJob(next.pluginId);
				expect(yield* rebuildsOf(next.pluginId)).toEqual([]);
				expect(yield* subjectState(first)).toEqual([{ replay: false, status: "ready" }]);
			}),
		testTimeout,
	);

	test.effect(
		"skips a disabled user, whose folds cannot run",
		() =>
			Effect.gen(function* () {
				const { installed, packageId } = yield* setup(countingFold, 2, null);
				yield* installFor(installed.pluginId, recipient);
				yield* (yield* DatabaseSession).run((db) =>
					db
						.update(tables.user)
						.set({ disabledAt: new Date() })
						.where(eq(tables.user.id, recipient)),
				);

				const next = yield* installRevisionPackage(foldedPackage(packageId, "v2", "changed-fold"));
				yield* activate(next.pluginId);
				yield* runRevisionReplayJob(next.pluginId);
				expect(yield* rebuildsOf(next.pluginId)).toEqual([{ status: "pending" }]);
				expect(yield* rebuildsOf(next.pluginId, recipient)).toEqual([]);
				expect(yield* queuedJobs("fold-rebuild", `${recipient}:${next.pluginId}`)).toEqual([]);
			}),
		testTimeout,
	);
});

const isDependentFold = (slug: string) => slug === "dependent.task";

const dependentPackage = (
	folds: PluginManifest["folds"],
	dependencies?: PluginManifest["dependencies"],
) => {
	const plugin = revisionPackage("dependent", "v1", "dependent-entity");
	return {
		...plugin,
		scripts: plugin.scripts.map((script) =>
			isDependentFold(script.slug)
				? Object.assign({}, script, { metadata: { ...script.metadata, kind: "fold" as const } })
				: script,
		),
		manifest: {
			...plugin.manifest,
			folds,
			...(dependencies === undefined ? {} : { dependencies }),
			scripts: plugin.manifest.scripts.map((script) =>
				isDependentFold(script.slug)
					? Object.assign({}, script, { kind: "fold" as const })
					: script,
			),
		},
	};
};

const installDependent = Effect.fn(function* (
	plugin: ReturnType<typeof dependentPackage>,
	fold: SubjectFold,
) {
	const installed = yield* installRevisionPackage(plugin, userId);
	const runs = yield* InstalledFold;
	const others = yield* Ref.get(runs);
	const folded: Array<string> = [];
	yield* Ref.set(runs, (call) =>
		call.principal.pluginRevision?.id === installed.pluginId
			? Effect.gen(function* () {
					const input = yield* Schema.decodeUnknownEffect(FoldInput)(call.input).pipe(Effect.orDie);
					folded.push(...input.subjects.map(({ subjectEntityId }) => subjectEntityId));
					return {
						logs: [],
						error: null,
						status: "completed" as const,
						value: {
							subjects: yield* Effect.forEach(input.subjects, (subject) =>
								Effect.map(fold(subject), (output) => ({
									changes: [],
									relationships: [],
									...output,
									subjectEntityId: subject.subjectEntityId,
								})),
							),
						},
					};
				})
			: others(call),
	);
	return { ...installed, folded };
});

const pluginSubject = (pluginId: string, entityId: EntityId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ value: tables.derivedValue.value, status: tables.derivedValue.status })
				.from(tables.derivedValue)
				.where(
					and(
						eq(tables.derivedValue.userId, userId),
						eq(tables.derivedValue.pluginId, pluginId),
						eq(tables.derivedValue.kind, "subject"),
						eq(tables.derivedValue.targetId, entityId),
					),
				),
		),
	);

const dueFoldJobs = (pluginId: string, entityId: EntityId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db.execute<{ due: boolean }>(
				`select run_at <= now() as due from job
				where kind = 'fold' and key = '${userId}:${pluginId}:${entityId}'`,
				"objects",
			),
		),
	);

const keyedRollups = (pluginId: string, entityId: EntityId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db.execute<{ rowKey: string; kind: null | string; occurrences: null | number }>(
				`select row_key as "rowKey", dimension1 as kind, measure2 as occurrences from derived_rollup
				where user_id = '${userId}' and plugin_id = '${pluginId}' and subject_entity_id = '${entityId}'
				order by row_key`,
				"objects",
			),
		),
	);

const keyingFold: SubjectFold = (subject) =>
	Effect.succeed({
		events: [],
		value: { runs: runsOf(subject) + 1 },
		rollups: Object.fromEntries(
			(subject.changes ?? []).flatMap(({ after }) =>
				after
					? [
							[
								after.id,
								{
									activity: {
										bucket: null,
										measures: { amount: null, occurrences: 1 },
										dimensions: { item: null, kind: valueOf(after) },
									},
								},
							] as const,
						]
					: [],
			),
		),
	});

layer(testLayer)((test) => {
	test.effect(
		"queues owner and dependent folds together and keeps their rollups separate",
		() =>
			Effect.gen(function* () {
				const { first, installed, packageId } = yield* setup();
				const dependency = { packageId, scope: "user" } as const;
				const owner = { kind: "package", ...dependency } as const;
				const dependent = yield* installDependent(
					dependentPackage(
						[
							{
								entityProperties: [],
								rollups: [activityRollup],
								scriptSlug: "dependent.task",
								events: [{ owner, eventSchemaSlug: "changed" }],
								subject: { owner, entitySchemaSlug: "folded-entity" },
							},
						],
						{ folded: dependency },
					),
					keyingFold,
				);
				yield* createChanged(installed.pluginId, first, ["one"]);
				expect(dependent.folded).toEqual([]);
				expect(yield* dueFoldJobs(installed.pluginId, first)).toEqual([{ due: true }]);
				expect(yield* dueFoldJobs(dependent.pluginId, first)).toEqual([{ due: true }]);
				yield* runFoldJob(dependent.pluginId, [first]);
				expect(dependent.folded).toEqual([first]);

				const [event] = yield* createChanged(installed.pluginId, first, ["two"]);
				assert(event);
				expect(yield* pluginSubject(installed.pluginId, first)).toEqual([
					{ status: "ready", value: { runs: 2 } },
				]);
				expect(dependent.folded).toEqual([first]);
				expect(yield* pluginSubject(dependent.pluginId, first)).toEqual([
					{ status: "pending", value: { runs: 1 } },
				]);
				expect(yield* dueFoldJobs(dependent.pluginId, first)).toEqual([{ due: true }]);

				yield* runFoldJob(dependent.pluginId, [first]);
				expect(dependent.folded).toEqual([first, first]);
				expect(yield* pluginSubject(dependent.pluginId, first)).toEqual([
					{ status: "ready", value: { runs: 2 } },
				]);
				expect(yield* keyedRollups(dependent.pluginId, first)).toEqual([
					{ kind: "two", occurrences: 1, rowKey: event.id },
				]);
				expect(yield* keyedRollups(installed.pluginId, first)).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"fails a fold of another owner's subject that writes event projections",
		() =>
			Effect.gen(function* () {
				const { first, installed, packageId } = yield* setup();
				const dependency = { packageId, scope: "user" } as const;
				const owner = { kind: "package", ...dependency } as const;
				const dependent = yield* installDependent(
					dependentPackage(
						[
							{
								entityProperties: [],
								scriptSlug: "dependent.task",
								events: [{ owner, eventSchemaSlug: "changed" }],
								subject: { owner, entitySchemaSlug: "folded-entity" },
							},
						],
						{ folded: dependency },
					),
					countingFold,
				);
				yield* createChanged(installed.pluginId, first, ["one"]);
				yield* runFoldJob(dependent.pluginId, [first]);
				const [event] = yield* createChanged(installed.pluginId, first, ["two"]);
				assert(event);
				const folds = yield* Folds;
				assertExitFails(
					yield* Effect.exit(
						Effect.flatMap(
							writer(dependent.pluginId, () => Effect.void),
							(folding) =>
								folds.fold(
									{ userId, entityIds: [first], pluginId: PluginId.make(dependent.pluginId) },
									folding,
								),
						),
					),
					new DbError({
						message: "A fold of another owner's subject can write only its value and rollup rows",
					}),
				);
				expect(dependent.folded).toEqual([first, first]);
				expect(yield* pluginSubject(dependent.pluginId, first)).toEqual([
					{ status: "pending", value: { runs: 1 } },
				]);
				expect(yield* derived(first)).toContainEqual({
					kind: "event",
					targetId: event.id,
					value: { value: "two" },
				});
			}),
		testTimeout,
	);
});

const dependencyFolds = (packageId: PluginPackageId) => {
	const dependency = { packageId, scope: "user" } as const;
	const owner = { kind: "package", ...dependency } as const;
	return dependentPackage(
		[
			{
				entityProperties: [],
				rollups: [activityRollup],
				scriptSlug: "dependent.task",
				events: [{ owner, eventSchemaSlug: "changed" }],
				subject: { owner, entitySchemaSlug: "folded-entity" },
			},
		],
		{ folded: dependency },
	);
};

const reschemedPackage = (
	packageId: PluginPackageId,
	version: string,
	eventSchemas: PluginManifest["entitySchemas"][number]["eventSchemas"],
) => {
	const plugin = foldedPackage(packageId, version);
	const [entity] = plugin.manifest.entitySchemas;
	assert(entity);
	return {
		...plugin,
		manifest: {
			...plugin.manifest,
			entitySchemas: [{ ...entity, eventSchemas }],
			folds: eventSchemas.length > 0 ? plugin.manifest.folds : [],
		},
	};
};

const foldedDependency = Effect.fn(function* () {
	const { first, installed, packageId } = yield* setup();
	const dependent = yield* installDependent(dependencyFolds(packageId), keyingFold);
	yield* recordInstallSignature(installed.pluginId);
	yield* recordInstallSignature(dependent.pluginId);
	yield* createChanged(installed.pluginId, first, ["one"]);
	yield* runFoldJob(dependent.pluginId, [first]);
	const [event] = yield* createChanged(installed.pluginId, first, ["two"]);
	assert(event);
	yield* runFoldJob(dependent.pluginId, [first]);
	expect(yield* keyedRollups(dependent.pluginId, first)).toEqual([
		{ kind: "two", occurrences: 1, rowKey: event.id },
	]);
	return { first, installed, dependent, packageId };
});

const needsUpdate = (pluginId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ needsUpdate: pluginNeedsUpdate("plugin") })
				.from(tables.plugin)
				.where(eq(tables.plugin.id, pluginId)),
		),
	);

const checkInstallation = (pluginId: string) =>
	Effect.gen(function* () {
		const marks = yield* FoldMarks;
		yield* (yield* DatabaseSession).transaction(
			marks.queueRevisionReplay({ userId, pluginId: PluginId.make(pluginId) }),
		);
	});

layer(testLayer)((test) => {
	test.effect(
		"replays a dependent's folds after its dependency activates only when their fold signature changed",
		() =>
			Effect.gen(function* () {
				const { dependent, packageId } = yield* foldedDependency();

				const rescripted = yield* installRevisionPackage(
					foldedPackage(packageId, "v2", "changed-fold"),
					userId,
				);
				yield* activate(rescripted.pluginId);
				yield* runRevisionReplayJob(rescripted.pluginId);
				expect(yield* rebuildsOf(rescripted.pluginId)).toEqual([{ status: "pending" }]);
				expect(yield* rebuildsOf(dependent.pluginId)).toEqual([]);

				const plugin = foldedPackage(packageId, "v3");
				const [event] = plugin.manifest.entitySchemas[0]?.eventSchemas ?? [];
				assert(event);
				const reschemed = yield* installRevisionPackage(
					reschemedPackage(packageId, "v3", [
						{
							...event,
							propertiesSchema: {
								fields: {
									...event.propertiesSchema.fields,
									note: { type: "string", description: "Note", label: { key: "test.note" } },
								},
							},
						},
					]),
					userId,
				);
				yield* activate(reschemed.pluginId);
				yield* runRevisionReplayJob(reschemed.pluginId);
				expect(yield* rebuildsOf(dependent.pluginId)).toEqual([{ status: "pending" }]);
			}),
		testTimeout,
	);

	test.effect(
		"leaves a fold over a schema its dependency removed dormant, deleting its outputs and needing an update",
		() =>
			Effect.gen(function* () {
				const { first, dependent, packageId } = yield* foldedDependency();
				expect(yield* needsUpdate(dependent.pluginId)).toEqual([{ needsUpdate: false }]);

				const removed = yield* installRevisionPackage(
					reschemedPackage(packageId, "v2", []),
					userId,
				);
				yield* activate(removed.pluginId);
				yield* runRevisionReplayJob(removed.pluginId);
				const [active] = yield* (yield* DatabaseSession).run((db) =>
					db
						.select({ revisionId: tables.plugin.activeRevisionId })
						.from(tables.plugin)
						.where(eq(tables.plugin.id, removed.pluginId)),
				);
				expect(active).toEqual({ revisionId: removed.revisionId });
				expect(yield* rebuildsOf(dependent.pluginId)).toEqual([{ status: "pending" }]);
				yield* runRebuildJob(PluginId.make(dependent.pluginId));
				expect(yield* keyedRollups(dependent.pluginId, first)).toEqual([]);
				expect(yield* rebuildsOf(dependent.pluginId)).toEqual([]);
				expect(yield* needsUpdate(dependent.pluginId)).toEqual([{ needsUpdate: true }]);
			}),
		testTimeout,
	);

	test.effect(
		"leaves a fold dormant while the user hides or uninstalls its dependency, and replays it once the dependency is back",
		() =>
			Effect.forEach(
				[
					[{ isHidden: true }, { isHidden: false }, [{ status: "pending" }]],
					[{ uninstalledAt: new Date() }, { uninstalledAt: null }, []],
				] as const,
				([away, back, dependencyRebuilds]) =>
					Effect.gen(function* () {
						const { first, installed, dependent } = yield* foldedDependency();
						const session = yield* DatabaseSession;
						const update = (state: Partial<typeof tables.pluginInstallation.$inferInsert>) =>
							session.run((db) =>
								db
									.update(tables.pluginInstallation)
									.set(state)
									.where(eq(tables.pluginInstallation.id, installed.installation.id)),
							);

						yield* update(away);
						yield* checkInstallation(installed.pluginId);
						expect(yield* rebuildsOf(installed.pluginId)).toEqual<unknown>(dependencyRebuilds);
						expect(yield* rebuildsOf(dependent.pluginId)).toEqual([{ status: "pending" }]);
						yield* runRebuildJob(PluginId.make(dependent.pluginId));
						expect(yield* keyedRollups(dependent.pluginId, first)).toEqual([]);
						expect(yield* needsUpdate(dependent.pluginId)).toEqual([{ needsUpdate: false }]);

						yield* update(back);
						yield* checkInstallation(installed.pluginId);
						expect(yield* rebuildsOf(dependent.pluginId)).toEqual([{ status: "pending" }]);
						yield* runRebuildJob(PluginId.make(dependent.pluginId));
						yield* runFoldJob(dependent.pluginId, [first]);
						expect(dependent.folded).toEqual([first, first, first]);
						expect(yield* pluginSubject(dependent.pluginId, first)).toEqual([
							{ status: "ready", value: { runs: 3 } },
						]);
					}),
				{ discard: true },
			),
		testTimeout,
	);

	test.effect(
		"replays nothing in a dependent when its dependency changes only an event projection",
		() =>
			Effect.gen(function* () {
				const { installed, dependent, packageId } = yield* foldedDependency();
				const [event] =
					foldedPackage(packageId, "v2").manifest.entitySchemas[0]?.eventSchemas ?? [];
				assert(event);
				const reprojected = yield* installRevisionPackage(
					reschemedPackage(packageId, "v2", [
						{ ...event, projection: { propertiesSchema: linkProjectionSchema } },
					]),
					userId,
				);
				yield* activate(reprojected.pluginId);
				yield* runRevisionReplayJob(reprojected.pluginId);
				expect(yield* rebuildsOf(installed.pluginId)).toEqual([{ status: "pending" }]);
				expect(yield* rebuildsOf(dependent.pluginId)).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"folds a dependency's writes made while the dependent was hidden once it is shown",
		() =>
			Effect.gen(function* () {
				const { first, installed, dependent } = yield* foldedDependency();
				const session = yield* DatabaseSession;
				const hide = (isHidden: boolean) =>
					Effect.andThen(
						session.run((db) =>
							db
								.update(tables.pluginInstallation)
								.set({ isHidden })
								.where(eq(tables.pluginInstallation.id, dependent.installation.id)),
						),
						checkInstallation(dependent.pluginId),
					);

				yield* hide(true);
				expect(yield* rebuildsOf(dependent.pluginId)).toEqual([{ status: "pending" }]);
				yield* runRebuildJob(PluginId.make(dependent.pluginId));
				yield* createChanged(installed.pluginId, first, ["three"]);

				yield* hide(false);
				expect(yield* rebuildsOf(dependent.pluginId)).toEqual([{ status: "pending" }]);
				yield* runRebuildJob(PluginId.make(dependent.pluginId));
				yield* runFoldJob(dependent.pluginId, [first]);
				expect(dependent.folded).toEqual([first, first, first]);
				expect(yield* pluginSubject(dependent.pluginId, first)).toEqual([
					{ status: "ready", value: { runs: 3 } },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"records the fold signature a restore's rebuild runs under, so the next check replays nothing",
		() =>
			Effect.gen(function* () {
				const { dependent } = yield* foldedDependency();
				const pluginId = PluginId.make(dependent.pluginId);
				yield* (yield* DatabaseSession).run((db) =>
					db
						.delete(tables.derivedFoldSignature)
						.where(eq(tables.derivedFoldSignature.userId, userId)),
				);
				yield* (yield* DatabaseSession).transaction(
					(yield* FoldMarks).queueRebuilds([{ userId, pluginId }]),
				);
				yield* runRebuildJob(pluginId);
				yield* checkInstallation(pluginId);
				expect(yield* rebuildsOf(pluginId)).toEqual([]);
			}),
		testTimeout,
	);
});

layer(testLayer)((test) => {
	test.effect(
		"folds a kernel collection from its kernel events",
		() =>
			Effect.gen(function* () {
				const definitions = yield* DefinitionRepository.make.pipe(
					Effect.provideServiceEffect(DefinitionCatalog, DefinitionCatalog.make),
				);
				const session = yield* DatabaseSession;
				yield* session.transaction(definitions.replaceKernelDefinitions(kernelDefinitionSource()));
				yield* (yield* DefinitionCatalog).replaceKernel;
				const { first } = yield* setup();
				const kernel = { kind: "kernel" } as const;
				const dependent = yield* installDependent(
					dependentPackage([
						{
							entityProperties: [],
							rollups: [activityRollup],
							scriptSlug: "dependent.task",
							subject: { owner: kernel, entitySchemaSlug: "collection" },
							events: [{ owner: kernel, eventSchemaSlug: "add-entity-to-collection" }],
						},
					]),
					countingFold,
				);
				const collection = EntityId.make(yield* randomUuid);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({ userId, name: "Shelf", id: collection, entitySchemaSlug: "collection" }),
				);
				const events = yield* EventsRepository;
				yield* write((transaction) =>
					Effect.flatMap(randomUuid, (id) =>
						events.createEvents(transaction, [
							{
								userId,
								entityId: collection,
								id: EventId.make(id),
								eventSchemaPluginId: null,
								propertiesSchema: { fields: {} },
								eventSchemaSlug: EventSchemaSlug.make("add-entity-to-collection"),
								properties: { entityId: first, entitySchemaSlug: "folded-entity" },
								eventSchemaName: { key: "test.added", namespace: KERNEL_NAMESPACE },
								occurredAt: DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z")),
							},
						]),
					),
				);
				expect(dependent.folded).toEqual([]);
				yield* runFoldJob(dependent.pluginId, [collection]);
				expect(dependent.folded).toEqual([collection]);
				expect(yield* pluginSubject(dependent.pluginId, collection)).toEqual([
					{ status: "ready", value: { runs: 1 } },
				]);
			}),
		testTimeout,
	);
});
