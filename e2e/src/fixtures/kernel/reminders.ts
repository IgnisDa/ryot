import type { ContractPayload } from "@ryot-io/contract/client";
import { remindersRecipe } from "@ryot-io/ryotql-recipes/reminders";
import { randomUuid } from "@ryot-io/testing/random";
import { DateTime, Effect } from "effect";

import type { Client } from "./auth";
import { executeRyotQLRecipe } from "./ryotql";

export const reminderSubmission = Effect.gen(function* () {
	return {
		idempotencyKey: yield* randomUuid,
		submittedAt: DateTime.formatIso(yield* DateTime.now),
	};
});

export const createReminder = (client: Client, payload: ContractPayload<"reminders", "create">) =>
	client.call((c) => c.reminders.create({ payload }));

export const listReminders = (client: Client) =>
	executeRyotQLRecipe(
		client,
		remindersRecipe,
		{ states: ["scheduled", "processing", "needs-scheduling", "settled", "cancelled"] },
		{ pages: { reminders: { limit: 100 } } },
	);

export const runReminderScan = (client: Client) =>
	client.adminCall((c) => c.testSupport.runReminderScan());
