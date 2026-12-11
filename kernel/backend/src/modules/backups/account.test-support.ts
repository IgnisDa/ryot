import { SignalSchemaSlug, type UserId } from "@ryot-io/contract/schema/brands";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { Effect } from "effect";

import { AutomationsRepository } from "#modules/automations/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

/** A new account with the default subscription to every active kernel signal. */
export const provisionAccount = Effect.fnUntraced(function* (userId: UserId) {
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(tables.user)
			.values({ id: userId, name: userId, email: `${userId}@example.test` })
			.onConflictDoNothing(),
	);
	const automations = yield* AutomationsRepository;
	for (const { slug, catalogState } of kernelDefinitionSource().signalSchemas) {
		if (catalogState === "active") {
			yield* automations.insertNotificationSubscription({
				userId,
				metadata: null,
				isActive: true,
				signalSchemaPluginId: null,
				signalSchemaSlug: SignalSchemaSlug.make(slug),
			});
		}
	}
});
