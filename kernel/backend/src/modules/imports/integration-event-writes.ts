import { DbError } from "@ryot-io/contract/errors";
import { CreateEventItem } from "@ryot-io/contract/modules/events/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import type { genericImportEventIntentSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Context, DateTime, Effect, Layer, Schema } from "effect";

import { eventCreateChanges } from "#modules/changes/changes";
import { toCreateEventsResponse } from "#modules/changes/outcomes";
import { ChangeSets } from "#modules/changes/service";
import { DomainLifecycleCommand } from "#modules/entities/write-context";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { IdempotencyKeys } from "#modules/mutations/idempotency";
import { DatabaseSession } from "#platform/db/session";
import type { WriteTransaction } from "#platform/db/write-transaction";
import { JobQueue, makeJobKind } from "#platform/jobs/queue";
import { registerJobHandler } from "#platform/jobs/worker";

import {
	IntegrationEventStreamKey,
	IntegrationEventStreamRepository,
} from "./integration-event-stream-repository";

const PendingEvent = Schema.Struct({
	event: CreateEventItem,
	intervalSeconds: Schema.Int,
	command: DomainLifecycleCommand,
	identity: Schema.NonEmptyString,
	fingerprint: Schema.NonEmptyString,
});

const FlushJob = makeJobKind("integration-event-flush", {
	concurrency: 8,
	payload: Schema.Struct({ ...IntegrationEventStreamKey.fields, dueAt: IsoUtcString }),
});

const FLUSH_RECHECK_SECONDS = 1;

type Coalescing = Exclude<typeof genericImportEventIntentSchema.Type.coalescing, undefined>;

/** An integration sample's commit, independent creates under the sample's own identity. */
const sampleCommit = (userId: UserId) =>
	({
		independentEvents: true,
		verbatimIdentities: { events: true },
		writer: { kind: "kernel", actorUserId: userId, scopeUserId: userId },
	}) as const;

const after = (instant: Date, seconds: number) =>
	DateTime.toDateUtc(DateTime.add(DateTime.fromDateUnsafe(instant), { seconds }));

export class IntegrationEventWrites extends Context.Service<IntegrationEventWrites>()(
	"@ryot-io/kernel-backend/modules/imports/integration-event-writes/IntegrationEventWrites",
	{
		make: Effect.gen(function* () {
			const streams = yield* IntegrationEventStreamRepository;
			const database = yield* DatabaseSession;
			const queue = yield* JobQueue;
			const changeSets = yield* ChangeSets;
			const keys = yield* IdempotencyKeys.make;
			const accounts = yield* AccountAdmission.make;

			const apply = Effect.fn("IntegrationEventWrites.apply")(function* (input: {
				identity: string;
				coalescing: Coalescing;
				event: CreateEventItem;
				key: IntegrationEventStreamKey;
				command: DomainLifecycleCommand;
			}) {
				const { key, event, command, identity, coalescing } = input;
				const observedAt = DateTime.toDateUtc(DateTime.makeUnsafe(command.occurredAt));
				const select = Effect.fnUntraced(function* (transaction?: WriteTransaction) {
					yield* accounts.admitAccount(key.userId, transaction);
					const unchanged = keys.recordImportItem(
						{ ...command, itemIdentity: identity },
						key.userId,
						"unchanged",
					);
					if (!(yield* streams.lock(key))) {
						return yield* unchanged.pipe(Effect.as(false));
					}
					const runId = command.causation.importRunId;
					if (
						runId &&
						(yield* keys.importItems({ runId, userId: key.userId, itemIdentities: [identity] }))
							.length > 0
					) {
						return false;
					}
					const state = yield* streams.read(key);
					if (
						state &&
						(observedAt < state.observedAt ||
							(observedAt.getTime() === state.observedAt.getTime() &&
								state.fingerprint === null &&
								coalescing.kind === "sample" &&
								state.pending === null))
					) {
						return yield* unchanged.pipe(Effect.as(false));
					}
					if (coalescing.kind === "boundary") {
						return true;
					}
					if (state?.fingerprint === coalescing.fingerprint) {
						yield* streams.write(key, { ...state, observedAt, pending: null });
						return yield* unchanged.pipe(Effect.as(false));
					}
					if (!state?.eligibleAt || observedAt >= state.eligibleAt) {
						return true;
					}
					yield* streams.write(key, {
						...state,
						observedAt,
						pending: {
							event,
							command,
							identity,
							fingerprint: coalescing.fingerprint,
							intervalSeconds: coalescing.intervalSeconds,
						} satisfies typeof PendingEvent.Type,
					});
					const payload = { ...key, dueAt: IsoUtcString.make(state.eligibleAt.toISOString()) };
					yield* queue
						.enqueue(FlushJob, payload, {
							userId: key.userId,
							runAt: state.eligibleAt,
							key: stableStringify(payload),
						})
						.pipe(
							Effect.mapError(
								() => new DbError({ message: "Could not schedule an integration event" }),
							),
						);
					return yield* unchanged.pipe(Effect.as(false));
				});
				const written = Effect.gen(function* () {
					const state = coalescing.kind === "boundary" ? yield* streams.read(key) : null;
					yield* streams.write(key, {
						observedAt,
						pending: null,
						fingerprint: coalescing.kind === "sample" ? coalescing.fingerprint : null,
						eligibleAt:
							coalescing.kind === "sample"
								? after(observedAt, coalescing.intervalSeconds)
								: (state?.eligibleAt ?? null),
					});
				});
				return yield* changeSets.commit(eventCreateChanges([event], [identity]), command, {
					...sampleCommit(key.userId),
					idempotency: { key: identity, kind: "event-creates" },
					precondition: { check: select, written: () => written },
				});
			});

			const flush = Effect.fn("IntegrationEventWrites.flush")(function* (
				key: typeof FlushJob.payload.Type,
			) {
				const state = yield* streams.read(key);
				if (!state?.pending || state.eligibleAt?.toISOString() !== key.dueAt) {
					return;
				}
				const dueAt = DateTime.toDateUtc(DateTime.makeUnsafe(key.dueAt));
				// A delivery accepted before the deadline may still replace or clear the pending sample.
				if (yield* streams.hasUnsettledDelivery(key, dueAt)) {
					yield* queue
						.enqueue(FlushJob, key, {
							userId: key.userId,
							key: stableStringify(key),
							runAt: after(yield* DateTime.nowAsDate, FLUSH_RECHECK_SECONDS),
						})
						.pipe(
							Effect.mapError(
								() => new DbError({ message: "Could not schedule an integration event" }),
							),
						);
					return;
				}
				const pending = yield* Schema.decodeUnknownEffect(PendingEvent)(state.pending);
				const command = {
					...pending.command,
					itemIdentity: stableStringify(["integration-event-flush", pending.command.itemIdentity]),
				};
				const select = Effect.fnUntraced(function* (transaction?: WriteTransaction) {
					yield* accounts.admitAccount(key.userId, transaction);
					if (!(yield* streams.lock(key))) {
						return false;
					}
					const current = yield* streams.read(key);
					if (!current?.pending || current.eligibleAt?.toISOString() !== key.dueAt) {
						return false;
					}
					const candidate = yield* Schema.decodeUnknownEffect(PendingEvent)(current.pending).pipe(
						Effect.mapError(() => new DbError({ message: "Invalid pending integration event" })),
					);
					return candidate.identity === pending.identity;
				});
				const written = streams.write(key, {
					pending: null,
					observedAt: state.observedAt,
					fingerprint: pending.fingerprint,
					eligibleAt: after(dueAt, pending.intervalSeconds),
				});
				const result = toCreateEventsResponse(
					(yield* changeSets.commit(
						eventCreateChanges([pending.event], [pending.identity]),
						command,
						{
							...sampleCommit(key.userId),
							precondition: { check: select, written: () => written },
						},
					)).outcomes,
				);
				if (
					result.failure ||
					result.outcomes.some(({ status }) => status === "skipped_by_policy")
				) {
					yield* database.transaction(
						Effect.gen(function* () {
							if (yield* select()) {
								yield* streams.write(key, { ...state, pending: null });
							}
						}),
					);
					if (result.failure) {
						yield* Effect.logWarning("Deferred integration event was rejected").pipe(
							Effect.annotateLogs({ ...key, reason: result.failure.reason.code }),
						);
					}
				}
			});
			return { apply, flush };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(IntegrationEventStreamRepository.layer),
	);
}

export const IntegrationEventFlushJobLive = registerJobHandler(FlushJob, (key) =>
	Effect.gen(function* () {
		yield* (yield* IntegrationEventWrites).flush(key);
	}),
);
