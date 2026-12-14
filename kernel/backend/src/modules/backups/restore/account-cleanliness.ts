import {
	type BackupAccountDataCategory,
	BackupBadRequest,
	BackupConflict,
} from "@ryot-io/contract/modules/backups/schemas";
import {
	definitionOwner,
	type SignalSchemaReference,
} from "@ryot-io/contract/modules/plugins/references";
import { SignalSchemaSlug, type UserId } from "@ryot-io/contract/schema/brands";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer } from "effect";

import { AuthRepository, type PortableUserProfile } from "#modules/accounts/auth/repository";
import { ApplicationsRepository } from "#modules/applications/repository";
import {
	AutomationsRepository,
	type StoredNotificationSubscription,
} from "#modules/automations/repository";
import { DefinitionRepository } from "#modules/definitions/repository";
import {
	type PluginInstallationHydratedState,
	PluginInstallationRepository,
} from "#modules/plugins/installations/repository";

import { BackupExportRepository } from "../export/repository";
import { isDefaultSystemInstallation } from "../installation-state";

const MAX_RESTORE_TARGET_INSTALLATIONS = 4_096;

export type AccountCleanlinessState = {
	readonly hasEvents: boolean;
	readonly hasAssistant: boolean;
	readonly hasReminders: boolean;
	readonly hasPluginDrafts: boolean;
	readonly hasIntegrations: boolean;
	readonly hasRelationships: boolean;
	readonly hasManagedAssets: boolean;
	readonly hasNonBootstrapEntities: boolean;
	readonly hasNotificationChannels: boolean;
	readonly hasCalendarSourceOverrides: boolean;
	readonly profile: null | PortableUserProfile;
	readonly defaultPreferences: Record<string, unknown>;
	readonly pluginState: ReadonlyArray<PluginInstallationHydratedState>;
	readonly expectedNotificationSubscriptions: ReadonlyArray<SignalSchemaReference>;
	readonly notificationSubscriptions: ReadonlyArray<StoredNotificationSubscription>;
};

const sameUnorderedRecords = (actual: ReadonlyArray<unknown>, expected: ReadonlyArray<unknown>) => {
	if (actual.length !== expected.length) {
		return false;
	}
	const remaining = [...expected];
	for (const value of actual) {
		const index = remaining.findIndex((candidate) => jsonValueEquals(value, candidate));
		if (index === -1) {
			return false;
		}
		remaining.splice(index, 1);
	}
	return true;
};

export const classifyAccountCleanliness = (
	state: AccountCleanlinessState,
): null | BackupAccountDataCategory => {
	if (
		!state.profile ||
		!jsonValueEquals(
			{
				...state.profile.preferences,
				reportingTimeZone: state.defaultPreferences["reportingTimeZone"],
			},
			state.defaultPreferences,
		)
	) {
		return "preferences";
	}
	if (state.hasAssistant) {
		return "assistant";
	}
	if (state.hasPluginDrafts) {
		return "plugin-drafts";
	}
	if (state.hasEvents) {
		return "events";
	}
	if (state.hasReminders) {
		return "reminders";
	}
	if (state.hasRelationships) {
		return "relationships";
	}
	if (state.hasNonBootstrapEntities) {
		return "entities";
	}
	if (state.hasManagedAssets) {
		return "managed-assets";
	}
	const subscriptions = state.notificationSubscriptions.map(
		({ isActive, metadata, signalSchemaSlug, signalSchemaPluginId }) => ({
			isActive,
			metadata,
			signal: { slug: signalSchemaSlug, owner: definitionOwner(signalSchemaPluginId) },
		}),
	);
	const expectedSubscriptions = state.expectedNotificationSubscriptions.map((signal) => ({
		signal,
		isActive: true,
		metadata: null,
	}));
	if (!sameUnorderedRecords(subscriptions, expectedSubscriptions)) {
		return "notification-subscriptions";
	}
	if (!state.pluginState.every(isDefaultSystemInstallation)) {
		return "plugin-state";
	}
	if (state.hasCalendarSourceOverrides) {
		return "calendar-source-overrides";
	}
	if (state.hasIntegrations) {
		return "integrations";
	}
	if (state.hasNotificationChannels) {
		return "notification-channels";
	}
	return null;
};

export class BackupAccountCleanliness extends Context.Service<BackupAccountCleanliness>()(
	"@ryot-io/kernel-backend/modules/backups/restore/account-cleanliness/BackupAccountCleanliness",
	{
		make: Effect.gen(function* () {
			const auth = yield* AuthRepository;
			const applications = yield* ApplicationsRepository;
			const definitions = yield* DefinitionRepository;
			const automations = yield* AutomationsRepository;
			const installations = yield* PluginInstallationRepository;
			const backupReads = yield* BackupExportRepository;

			const assertAccountIsClean = Effect.fn("BackupAccountCleanliness.assertAccountIsClean")(
				function* (userId: UserId) {
					const profile = yield* auth.getPortableProfile(userId);
					if (!profile) {
						return yield* new BackupBadRequest({ reason: { code: "account-not-found" } });
					}
					if (
						(yield* applications.defaultFor(userId)) ||
						(yield* applications.rules(userId)).length > 0 ||
						(yield* applications.exportNotes(userId, "")).length > 0
					) {
						return yield* new BackupConflict({
							reason: { category: "preferences", code: "account-not-clean" },
						});
					}
					const snapshot = yield* definitions.getUserSnapshot(userId, { listed: true });
					const flags = yield* backupReads.inspectRestoreTarget(userId);
					if (!flags) {
						return yield* new BackupBadRequest({ reason: { code: "account-not-found" } });
					}
					const expectedNotificationSubscriptions = Object.values(snapshot.signalSchemas)
						.filter(({ catalogState }) => catalogState === "active")
						.map(({ slug, pluginId }) => ({
							owner: definitionOwner(pluginId),
							slug: SignalSchemaSlug.make(slug),
						}));
					const subscriptions = yield* automations.listNotificationSubscriptionsForBackup(userId, {
						limit: expectedNotificationSubscriptions.length + 1,
					});
					const states = yield* installations.listHydratedForUser(
						userId,
						MAX_RESTORE_TARGET_INSTALLATIONS + 1,
					);
					const category = classifyAccountCleanliness({
						...flags,
						profile,
						pluginState: states,
						expectedNotificationSubscriptions,
						notificationSubscriptions: subscriptions,
						defaultPreferences: { ...defaultUserPreferences },
					});
					if (category) {
						return yield* new BackupConflict({ reason: { category, code: "account-not-clean" } });
					}
					if (states.length > MAX_RESTORE_TARGET_INSTALLATIONS) {
						return yield* new BackupConflict({
							reason: { category: "plugin-state", code: "account-not-clean" },
						});
					}
					return undefined;
				},
			);

			return { assertAccountIsClean };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(Layer.merge(ApplicationsRepository.layer, BackupExportRepository.layer)),
	);
}
