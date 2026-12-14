import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import { ReminderInvalid } from "@ryot-io/contract/modules/reminders/schemas";
import { AutomationExecutionId, EntityId, ReminderId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Context, DateTime, Deferred, Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { LifecyclePlannerServiceLive } from "#modules/automations/layer";
import {
	automationTriggersLayer,
	noLifecycleWorkLayer,
	noPoliciesLayer,
} from "#modules/automations/lifecycle.test-support";
import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { SignalEmissionService } from "#modules/automations/signal-service";
import {
	clearUserData,
	mergeUserData,
	userDataChangeSets,
} from "#modules/changes/change-sets.test-support";
import { ChangeSets } from "#modules/changes/service";
import { EventSchemaReader } from "#modules/definitions/event-schemas";
import { EntitiesRepository } from "#modules/entities/repository";
import { EntityUserDataAttachments } from "#modules/entities/user-data/attachments";
import { EntityUserDataGraphRepository } from "#modules/entities/user-data/graph-repository";
import { EntityUserDataService } from "#modules/entities/user-data/service";
import { DomainWriteChecksLive } from "#modules/entities/write-context";
import { EventsRepository } from "#modules/events/repository";
import { NotificationAdmissions } from "#modules/notifications/admission";
import { deliverEnabledChannels } from "#modules/notifications/deliver-enabled-channels";
import { NotificationDeliveryService } from "#modules/notifications/delivery";
import { NotificationRunLedger } from "#modules/notifications/run-ledger";
import {
	claimNotificationDelivery,
	createNotificationChannel,
	findNotificationDelivery,
	notificationDeliveries,
	notificationStoreLayer,
} from "#modules/notifications/store.test-support";
import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { RelationshipsService } from "#modules/relationships/service";
import { unavailableComputedQueriesLayer } from "#modules/ryotql/computed.test-support";
import { RyotQLService } from "#modules/ryotql/service";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import { kernelMessageRegistryLayer } from "#platform/messages.test-support";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer, makeWorkflowEngine } from "#testing/effect";

import { ReminderEntityLifecycleLive } from "./entity-lifecycle";
import { reminderTestInput } from "./reminders.test-support";
import { RemindersRepository } from "./repository";
import { RemindersService } from "./service";
import { ReminderWorker } from "./worker";

class WorkerEvidence extends Context.Service<WorkerEvidence, { sends: Effect.Effect<number> }>()(
	"@ryot-io/kernel-backend/modules/reminders/worker.integration.test/WorkerEvidence",
) {}

const execution = Layer.effectContext(
	Effect.gen(function* () {
		const sends = yield* Ref.make(0);
		return Context.make(WorkerEvidence, { sends: Ref.get(sends) }).pipe(
			Context.add(NotificationDeliveryService, {
				prepare: () => Effect.succeed({ execute: Ref.update(sends, (count) => count + 1) }),
			}),
		);
	}),
);

const repositories = Layer.mergeAll(
	RemindersRepository.layer,
	notificationStoreLayer,
	AuthRepository.layer,
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	kernelMessageRegistryLayer,
	EntitiesRepository.layer,
	EntityUserDataGraphRepository.layer,
	RelationshipsRepository.layer,
	automationTriggersLayer,
	NotificationRunLedger.layer,
	EventsRepository.layer,
);
const dependencies = SignalEmissionService.layer.pipe(
	Layer.provideMerge(
		Layer.merge(
			LifecyclePlannerServiceLive.pipe(Layer.provide(noLifecycleWorkLayer)),
			noPoliciesLayer,
		),
	),
	Layer.provideMerge(execution),
	Layer.provideMerge(repositories),
	Layer.provideMerge(revisionDatabaseLayer),
	Layer.provideMerge(makeAppConfigLayer()),
);
const services = ReminderWorker.layer.pipe(
	Layer.provideMerge(Layer.effect(ChangeSets, userDataChangeSets())),
	Layer.provideMerge(
		Layer.mergeAll(
			RemindersService.layer,
			NotificationAdmissions.layer.pipe(Layer.provide(JobQueue.layer)),
			EntityUserDataService.layer,
		).pipe(
			Layer.provideMerge(ReminderEntityLifecycleLive),
			Layer.provide(Layer.mock(RelationshipsService)({})),
			Layer.provideMerge(
				Layer.mergeAll(
					EventSchemaReader.layer,
					DomainWriteChecksLive,
					WorkflowExecutionNotifications.layer,
				),
			),
			Layer.provideMerge(dependencies),
			Layer.provideMerge(Layer.succeed(WorkflowEngine, makeWorkflowEngine())),
		),
	),
);

const lifecycleCommand = (input: Effect.Success<ReturnType<typeof reminderTestInput>>) =>
	rootLifecycleCommand({
		source: "api",
		lane: "interactive",
		accountUserId: input.user.id,
		itemIdentity: "reminder-lifecycle",
		occurredAt: input.body.submittedAt,
		initiator: { kind: "user", id: input.user.id },
		executionId: AutomationExecutionId.make(crypto.randomUUID()),
	});

const processingInput = Effect.fnUntraced(function* () {
	const input = yield* reminderTestInput();
	const channel = yield* createNotificationChannel({
		isDisabled: false,
		userId: input.user.id,
		channelSpecifics: { kind: "ntfy", topic: "topic" },
	});
	const created = yield* (yield* RemindersService).create(input.user, input.body);
	yield* TestClock.adjust("2 hours");
	yield* (yield* ReminderWorker).run();
	const row = yield* (yield* RemindersRepository).findForUser(input.user.id, created.id);
	assert(row?.notificationId);
	return { ...input, row, channel, notificationId: row.notificationId };
});

layer(services)((test) => {
	test.effect(
		"rejects reminder mutations and delayed deliveries from a retiring account",
		() =>
			Effect.gen(function* () {
				const input = yield* processingInput();
				yield* (yield* DatabaseSession).run((db) =>
					db
						.update(tables.user)
						.set({ retiringAt: new Date() })
						.where(eq(tables.user.id, input.user.id)),
				);
				const before = yield* (yield* WorkerEvidence).sends;
				assertExitFails(
					yield* deliverEnabledChannels({
						accountUserId: input.user.id,
						notificationId: input.notificationId,
					}).pipe(Effect.exit),
					new DbError({ message: "Mutation command account is being retired" }),
				);
				assertExitFails(
					yield* (yield* RemindersService)
						.cancel(input.user, ReminderId.make(input.row.id), { revision: input.row.revision })
						.pipe(Effect.exit),
					new DbError({ message: "Mutation command account is being retired" }),
				);
				expect(yield* (yield* WorkerEvidence).sends).toBe(before);
			}),
		testTimeout,
	);
	test.effect(
		"clearing during preparation revokes the queued send before it can claim transport",
		() =>
			Effect.gen(function* () {
				const input = yield* processingInput();
				const preparing = yield* Deferred.make<void>();
				const resume = yield* Deferred.make<void>();
				const sends = yield* Ref.make(0);
				const send = yield* deliverEnabledChannels({
					accountUserId: input.user.id,
					notificationId: input.notificationId,
				}).pipe(
					Effect.provideService(NotificationDeliveryService, {
						prepare: () =>
							Effect.gen(function* () {
								yield* Deferred.succeed(preparing, undefined);
								yield* Deferred.await(resume);
								return { execute: Ref.update(sends, (count) => count + 1) };
							}),
					}),
					Effect.forkChild,
				);
				yield* Deferred.await(preparing);
				yield* clearUserData(input.user.id, input.body.entityId, lifecycleCommand(input));
				yield* Deferred.succeed(resume, undefined);
				yield* Fiber.join(send);
				expect(yield* Ref.get(sends)).toBe(0);
				expect(yield* notificationDeliveries(input.notificationId)).toMatchObject([
					{ status: "skipped", reason: "source-cancelled" },
				]);
			}),
		testTimeout,
	);
	test.effect(
		"clearing after a send claim preserves its result without allowing a second request",
		() =>
			Effect.gen(function* () {
				const input = yield* processingInput();
				const sending = yield* Deferred.make<void>();
				const accepted = yield* Deferred.make<void>();
				const sends = yield* Ref.make(0);
				const payload = { accountUserId: input.user.id, notificationId: input.notificationId };
				const transport = {
					prepare: () =>
						Effect.succeed({
							execute: Effect.gen(function* () {
								yield* Ref.update(sends, (count) => count + 1);
								yield* Deferred.succeed(sending, undefined);
								yield* Deferred.await(accepted);
							}),
						}),
				};
				const send = yield* deliverEnabledChannels(payload).pipe(
					Effect.provideService(NotificationDeliveryService, transport),
					Effect.forkChild,
				);
				yield* Deferred.await(sending);
				yield* clearUserData(input.user.id, input.body.entityId, lifecycleCommand(input));
				yield* Deferred.succeed(accepted, undefined);
				yield* Fiber.join(send);
				yield* deliverEnabledChannels(payload).pipe(
					Effect.provideService(NotificationDeliveryService, transport),
				);
				expect(yield* Ref.get(sends)).toBe(1);
				expect(yield* notificationDeliveries(input.notificationId)).toMatchObject([
					{ status: "accepted" },
				]);
			}),
		testTimeout,
	);
	test.effect(
		"merges independent occurrences without changing admitted messages or occurrence identities",
		() =>
			Effect.gen(function* () {
				const input = yield* processingInput();
				const session = yield* DatabaseSession;
				const destination = EntityId.make(yield* randomUuid);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({
							id: destination,
							name: "Destination",
							userId: input.user.id,
							entitySchemaPluginId: null,
							entitySchemaSlug: "collection",
						}),
				);
				const next = DateTime.formatIso(
					DateTime.addDuration(DateTime.makeUnsafe(input.body.dueAt), "1 day"),
				);
				const other = yield* (yield* RemindersService).create(input.user, {
					...input.body,
					dueAt: next,
					entityId: destination,
					idempotencyKey: "destination-reminder",
					submittedAt: (yield* DateTime.nowAsDate).toISOString(),
				});
				const requestBefore = (yield* findNotificationDelivery(input.notificationId))?.request;
				yield* mergeUserData(
					input.user.id,
					{ mergeInto: destination, mergeFrom: input.body.entityId },
					lifecycleCommand(input),
				);
				const reminders = yield* (yield* EntityUserDataAttachments).list({
					userId: input.user.id,
					entityIds: [destination],
				});
				expect(new Set(reminders.map(({ id }) => id))).toEqual(new Set([other.id, input.row.id]));
				expect(
					yield* (yield* RemindersRepository).findForUser(input.user.id, input.row.id),
				).toMatchObject({
					state: "processing",
					entityId: destination,
					notificationId: input.notificationId,
				});
				expect((yield* findNotificationDelivery(input.notificationId))?.request).toEqual(
					requestBefore,
				);
			}),
		testTimeout,
	);
	test.effect(
		"crosses due pages and keeps a reminder scheduled when notification admission fails",
		() =>
			Effect.gen(function* () {
				const { user, body } = yield* reminderTestInput();
				yield* createNotificationChannel({
					userId: user.id,
					isDisabled: false,
					channelSpecifics: { kind: "ntfy", topic: "topic" },
				});
				const service = yield* RemindersService;
				const created = yield* Effect.forEach(
					Array.from({ length: 51 }, (_, index) => index),
					(index) => service.create(user, { ...body, idempotencyKey: `page-${index}` }),
				);
				const first = created[0];
				assert(first);
				const admissions = yield* NotificationAdmissions;
				const worker = yield* ReminderWorker.make.pipe(
					Effect.provideService(NotificationAdmissions, {
						...admissions,
						admitWithin: (input, transaction) =>
							input.sourceKey === `reminder:${first.id}`
								? admissions
										.admitWithin(input, transaction)
										.pipe(Effect.andThen(Effect.fail(new DbError({ message: "Admission failed" }))))
								: admissions.admitWithin(input, transaction),
					}),
				);
				yield* TestClock.adjust("2 hours");
				yield* worker.run();
				const repository = yield* RemindersRepository;
				expect(yield* repository.findForUser(user.id, first.id)).toMatchObject({
					revision: 1,
					state: "scheduled",
					notificationId: null,
				});
				for (const item of created.slice(1)) {
					expect((yield* repository.findForUser(user.id, item.id))?.state).toBe("processing");
				}
				yield* TestClock.adjust("2 minutes");
				yield* (yield* ReminderWorker).run();
				expect((yield* repository.findForUser(user.id, first.id))?.state).toBe("processing");
			}),
		testTimeout,
	);
	test.effect(
		"reports no enabled channels without claiming successful delivery",
		() =>
			Effect.gen(function* () {
				const { user, body } = yield* reminderTestInput();
				const created = yield* (yield* RemindersService).create(user, body);
				yield* TestClock.adjust("2 hours");
				yield* (yield* ReminderWorker).run();
				const repository = yield* RemindersRepository;
				expect(yield* repository.findForUser(user.id, created.id)).toMatchObject({
					state: "settled",
					outcome: "not-sent",
					reason: "no-enabled-channels",
				});
			}),
		testTimeout,
	);
	test.effect(
		"admits one immutable notification under concurrent overdue scans and rejects edits once processing",
		() =>
			Effect.gen(function* () {
				const { user, body } = yield* reminderTestInput();
				yield* createNotificationChannel({
					userId: user.id,
					isDisabled: false,
					channelSpecifics: { kind: "ntfy", topic: "topic" },
				});
				const created = yield* (yield* RemindersService).create(user, body);
				yield* TestClock.adjust("2 hours");
				const worker = yield* ReminderWorker;
				yield* Effect.all([worker.run(), worker.run()], { concurrency: 2 });
				const stored = yield* (yield* RemindersRepository).findForUser(user.id, created.id);
				assert(stored?.notificationId);
				expect(stored).toMatchObject({ revision: 2, state: "processing", message: "A reminder" });
				const admitted = yield* findNotificationDelivery(stored.notificationId);
				expect(admitted?.sourceKey).toBe(`reminder:${created.id}`);
				assertExitFails(
					yield* (yield* RemindersService)
						.edit(user, created.id, {
							message: "Changed",
							timezone: body.timezone,
							revision: stored.revision,
							dueAt: DateTime.formatIso(
								DateTime.addDuration(DateTime.makeUnsafe(body.dueAt), "1 day"),
							),
						})
						.pipe(Effect.exit),
					new ReminderInvalid({ reason: "invalid-state" }),
				);
			}),
		testTimeout,
	);
	test.effect.each(["edit", "cancel"] as const)(
		"due/%s race preserves the committed change",
		(action) =>
			Effect.gen(function* () {
				const { user, body } = yield* reminderTestInput();
				const service = yield* RemindersService;
				const created = yield* service.create(user, body);
				yield* TestClock.adjust("2 hours");
				const repository = yield* RemindersRepository;
				const selected = yield* Deferred.make<void>();
				const release = yield* Deferred.make<void>();
				const futureDueAt = DateTime.formatIso(
					DateTime.addDuration(DateTime.makeUnsafe(body.dueAt), "1 day"),
				);
				const worker = yield* ReminderWorker.make.pipe(
					Effect.provideService(RemindersRepository, {
						...repository,
						listDue: (now, after) =>
							repository.listDue(now, after).pipe(
								Effect.tap(() => Deferred.succeed(selected, undefined)),
								Effect.tap(() => Deferred.await(release)),
							),
					}),
				);
				const fiber = yield* worker.run().pipe(Effect.forkChild);
				yield* Deferred.await(selected);
				if (action === "edit") {
					yield* service.edit(user, created.id, {
						revision: 1,
						dueAt: futureDueAt,
						timezone: body.timezone,
						message: "Edited before admission",
					});
				} else {
					yield* service.cancel(user, created.id, { revision: 1 });
				}
				yield* Deferred.succeed(release, undefined);
				yield* Fiber.join(fiber);
				const stored = yield* repository.findForUser(user.id, created.id);
				assert(stored);
				expect(stored).toMatchObject({ revision: 2, notificationId: null });
				if (action === "edit") {
					expect(stored).toMatchObject({
						state: "scheduled",
						timezone: body.timezone,
						message: "Edited before admission",
					});
					expect(stored.dueAt?.toISOString()).toBe(futureDueAt);
				} else {
					expect(stored.state).toBe("cancelled");
				}
			}),
		testTimeout,
	);
	test.effect(
		"settles from the delivery ledger after enabled channels finish",
		() =>
			Effect.gen(function* () {
				const input = yield* processingInput();
				const repository = yield* RemindersRepository;
				expect((yield* repository.findForUser(input.user.id, input.row.id))?.state).toBe(
					"processing",
				);
				yield* deliverEnabledChannels({
					accountUserId: input.user.id,
					notificationId: input.notificationId,
				});
				yield* TestClock.adjust("2 minutes");
				yield* (yield* ReminderWorker).run();
				expect(yield* repository.findForUser(input.user.id, input.row.id)).toMatchObject({
					state: "settled",
					outcome: "accepted",
				});
			}),
		testTimeout,
	);
	test.effect(
		"cancellation revokes queued delivery without sending",
		() =>
			Effect.gen(function* () {
				const input = yield* processingInput();
				const before = yield* (yield* WorkerEvidence).sends;
				expect(
					(yield* (yield* RemindersService).cancel(input.user, ReminderId.make(input.row.id), {
						revision: input.row.revision,
					})).sendStarted,
				).toBe(false);
				yield* deliverEnabledChannels({
					accountUserId: input.user.id,
					notificationId: input.notificationId,
				});
				expect(yield* (yield* WorkerEvidence).sends).toBe(before);
				expect(yield* notificationDeliveries(input.notificationId)).toMatchObject([
					{ status: "skipped", reason: "source-cancelled" },
				]);
			}),
		testTimeout,
	);
	test.effect(
		"marks an abandoned send Unknown without acquiring another transport claim",
		() =>
			Effect.gen(function* () {
				const input = yield* processingInput();
				const now = yield* DateTime.nowAsDate;
				yield* (yield* DatabaseSession).transaction(
					claimNotificationDelivery({
						now,
						disabled: false,
						channelId: input.channel.id,
						attemptId: "abandoned-attempt",
						notificationId: input.notificationId,
					}),
				);
				yield* TestClock.adjust("2 minutes");
				const before = yield* (yield* WorkerEvidence).sends;
				yield* (yield* ReminderWorker).run();
				expect(
					yield* (yield* RemindersRepository).findForUser(input.user.id, input.row.id),
				).toMatchObject({ state: "settled", outcome: "unknown" });
				yield* deliverEnabledChannels({
					accountUserId: input.user.id,
					notificationId: input.notificationId,
				});
				expect(yield* (yield* WorkerEvidence).sends).toBe(before);
			}),
		testTimeout,
	);
});
