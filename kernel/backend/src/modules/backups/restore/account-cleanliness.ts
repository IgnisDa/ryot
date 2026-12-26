import {
	type BackupAccountDataCategory,
	BackupBadRequest,
	BackupConflict,
} from "@ryot-io/contract/modules/backups/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer } from "effect";

import { AuthRepository, type PortableUserProfile } from "#modules/accounts/auth/repository";
import { ApplicationsRepository } from "#modules/applications/repository";
import {
	type PluginInstallationHydratedState,
	PluginInstallationRepository,
} from "#modules/plugins/installations/repository";

import { BackupExportRepository } from "../export/repository";
import { isDefaultSystemInstallation } from "../installation-state";

const MAX_RESTORE_TARGET_INSTALLATIONS = 4_096;

export type AccountCleanlinessState = {
	readonly hasEvents: boolean;
	readonly hasReminders: boolean;
	readonly hasIntegrations: boolean;
	readonly hasRelationships: boolean;
	readonly hasManagedAssets: boolean;
	readonly hasNonBootstrapEntities: boolean;
	readonly hasNotificationChannels: boolean;
	readonly hasCalendarSourceOverrides: boolean;
	readonly profile: null | PortableUserProfile;
	readonly defaultPreferences: Record<string, unknown>;
	readonly pluginState: ReadonlyArray<PluginInstallationHydratedState>;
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
			const installations = yield* PluginInstallationRepository;
			const backupReads = yield* BackupExportRepository;

			const assertAccountIsClean = Effect.fn("BackupAccountCleanliness.assertAccountIsClean")(
				function* (userId: UserId) {
					const profile = yield* auth.getPortableProfile(userId);
					if (!profile) {
						return yield* new BackupBadRequest({ reason: { code: "account-not-found" } });
					}
					if (yield* applications.defaultFor(userId)) {
						return yield* new BackupConflict({
							reason: { category: "preferences", code: "account-not-clean" },
						});
					}
					const flags = yield* backupReads.inspectRestoreTarget(userId);
					if (!flags) {
						return yield* new BackupBadRequest({ reason: { code: "account-not-found" } });
					}
					const states = yield* installations.listHydratedForUser(
						userId,
						MAX_RESTORE_TARGET_INSTALLATIONS + 1,
					);
					const category = classifyAccountCleanliness({
						...flags,
						profile,
						pluginState: states,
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
