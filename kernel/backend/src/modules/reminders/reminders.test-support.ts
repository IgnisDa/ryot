import type { CurrentUserValue } from "@ryot-app/contract/auth-middleware";
import type { CreateReminderBody } from "@ryot-app/contract/modules/reminders/schemas";
import { EntityId, UserId } from "@ryot-app/contract/schema/brands";
import { UTC } from "@ryot-app/contract/schema/time-zone";
import { kernelDefinitionSource } from "@ryot-app/definitions/kernel-definitions";
import { randomUuid } from "@ryot-app/testing/random";
import { DateTime, Effect } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { RemindersRepository } from "./repository";

export const reminderTestInput = Effect.fnUntraced(function* () {
	const session = yield* DatabaseSession;
	const id = UserId.make(yield* randomUuid);
	const user = {
		id,
		image: null,
		name: "Owner",
		email: `${id}@example.test`,
		preferences: {
			weekStart: null,
			interfaceLocale: null,
			contentLanguage: null,
			reportingTimeZone: UTC,
			ratingScale: "hundred",
			disableIntegrations: false,
		},
	} satisfies CurrentUserValue;
	const entityId = EntityId.make(yield* randomUuid);
	yield* session.transaction(
		Effect.gen(function* () {
			yield* (yield* DefinitionRepository).replaceKernelDefinitions(kernelDefinitionSource());
			yield* session.run((db) =>
				db.insert(tables.user).values({ id, name: user.name, email: user.email }),
			);
			yield* session.run((db) =>
				db
					.insert(tables.entity)
					.values({
						userId: id,
						id: entityId,
						name: "Target",
						entitySchemaPluginId: null,
						entitySchemaSlug: "collection",
					}),
			);
		}),
	);
	const now = yield* DateTime.nowAsDate;
	const body: CreateReminderBody = {
		entityId,
		replaces: null,
		parentEntityId: null,
		timezone: "Asia/Kolkata",
		message: "  A reminder  ",
		submittedAt: now.toISOString(),
		idempotencyKey: yield* randomUuid,
		dueAt: DateTime.formatIso(DateTime.addDuration(DateTime.makeUnsafe(now), "1 hour")),
	};
	return { user, body };
});

export const findUserReminder = (
	...input: Parameters<RemindersRepository["Service"]["findForUser"]>
) => Effect.flatMap(RemindersRepository.make, (reminders) => reminders.findForUser(...input));

export const listEntityReminders = (
	input: Parameters<RemindersRepository["Service"]["listForEntities"]>[0],
) => Effect.flatMap(RemindersRepository.make, (reminders) => reminders.listForEntities(input));

export const withReminderStore = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	effect.pipe(Effect.provideServiceEffect(RemindersRepository, RemindersRepository.make));
