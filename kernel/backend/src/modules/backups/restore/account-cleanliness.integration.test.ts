import { describe, expect, it } from "bun:test";

import {
	CalendarSourceSlug,
	NotificationSubscriptionId,
	PluginId,
	SignalSchemaSlug,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { inArray } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { ApplicationsRepository } from "#modules/applications/repository";
import { AutomationsRepository } from "#modules/automations/repository";
import { CalendarSourcesServiceLive } from "#modules/calendar-sources/layer";
import { CalendarSourcesService } from "#modules/calendar-sources/service";
import { calendarSourcePackage } from "#modules/calendar-sources/test-support";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { BackupExportRepository } from "../export/repository";
import {
	type AccountCleanlinessState,
	BackupAccountCleanliness,
	classifyAccountCleanliness,
} from "./account-cleanliness";

const systemInstallation = (
	overrides: Partial<AccountCleanlinessState["pluginState"][number]> = {},
) =>
	({
		config: {},
		sortOrder: 0,
		id: "state-id",
		health: "ready",
		isHidden: false,
		userSettings: {},
		healthReason: null,
		isInitialized: true,
		uninstalledAt: null,
		pluginScope: "system",
		createdAt: new Date(0),
		updatedAt: new Date(0),
		incompatibilityReason: null,
		activeConfigRevisionId: null,
		pluginId: "example-plugin-id",
		userId: UserId.make("user-id"),
		packageId: testPluginPackageId(),
		...overrides,
	}) as const;

const cleanState = (overrides: Partial<AccountCleanlinessState> = {}): AccountCleanlinessState => ({
	pluginState: [],
	hasEvents: false,
	hasAssistant: false,
	hasReminders: false,
	hasPluginDrafts: false,
	hasIntegrations: false,
	hasRelationships: false,
	hasManagedAssets: false,
	notificationSubscriptions: [],
	hasNonBootstrapEntities: false,
	hasNotificationChannels: false,
	hasCalendarSourceOverrides: false,
	expectedNotificationSubscriptions: [],
	defaultPreferences: { ...defaultUserPreferences },
	profile: {
		image: null,
		name: "User",
		pluginPublisher: null,
		preferences: { ...defaultUserPreferences },
	},
	...overrides,
});

const subscription = (
	owner: null | string,
): AccountCleanlinessState["notificationSubscriptions"][number] => ({
	metadata: null,
	isActive: true,
	signalSchemaPluginId: owner,
	userId: UserId.make("user-id"),
	createdAt: new Date(0).toISOString(),
	updatedAt: new Date(0).toISOString(),
	signalSchemaSlug: SignalSchemaSlug.make("signal"),
	id: NotificationSubscriptionId.make(`subscription-${owner}`),
});

describe("classifyAccountCleanliness", () => {
	it("accepts an account without entities", () => {
		expect(classifyAccountCleanliness(cleanState())).toBeNull();
	});

	it("accepts an account holding only default system installations", () => {
		expect(
			classifyAccountCleanliness(
				cleanState({
					pluginState: [
						systemInstallation(),
						systemInstallation({ pluginId: "sample-plugin-id" }),
						systemInstallation({ health: "installing", pluginId: "shipped-plugin-id" }),
					],
				}),
			),
		).toBeNull();
	});

	it("ignores the reporting zone chosen at account creation", () => {
		expect(
			classifyAccountCleanliness(
				cleanState({
					profile: {
						image: null,
						name: "User",
						pluginPublisher: null,
						preferences: {
							...defaultUserPreferences,
							reportingTimeZone: TimeZone.make("America/New_York"),
						},
					},
				}),
			),
		).toBeNull();
	});

	it("accepts owner-qualified same-named default subscriptions", () => {
		expect(
			classifyAccountCleanliness(
				cleanState({
					notificationSubscriptions: [
						subscription(null),
						subscription("first"),
						subscription("second"),
					],
					expectedNotificationSubscriptions: [
						{ owner: { kind: "kernel" }, slug: SignalSchemaSlug.make("signal") },
						{
							slug: SignalSchemaSlug.make("signal"),
							owner: { kind: "plugin", pluginId: PluginId.make("first") },
						},
						{
							slug: SignalSchemaSlug.make("signal"),
							owner: { kind: "plugin", pluginId: PluginId.make("second") },
						},
					],
				}),
			),
		).toBeNull();
	});

	it("rejects a same-named subscription belonging to a different owner", () => {
		expect(
			classifyAccountCleanliness(
				cleanState({
					notificationSubscriptions: [subscription("foreign")],
					expectedNotificationSubscriptions: [
						{ owner: { kind: "kernel" }, slug: SignalSchemaSlug.make("signal") },
					],
				}),
			),
		).toBe("notification-subscriptions");
	});

	it.each([
		[
			"preferences",
			{
				profile: {
					image: null,
					name: "User",
					pluginPublisher: null,
					preferences: { ...defaultUserPreferences, disableIntegrations: true },
				},
			},
		],
		["events", { hasEvents: true }],
		["reminders", { hasReminders: true }],
		["managed-assets", { hasManagedAssets: true }],
		["relationships", { hasRelationships: true }],
		["entities", { hasNonBootstrapEntities: true }],
		[
			"notification-subscriptions",
			{
				notificationSubscriptions: [
					{
						metadata: null,
						isActive: false,
						signalSchemaPluginId: null,
						userId: UserId.make("user-id"),
						createdAt: new Date(0).toISOString(),
						updatedAt: new Date(0).toISOString(),
						id: NotificationSubscriptionId.make("rule-id"),
						signalSchemaSlug: SignalSchemaSlug.make("signal"),
					},
				],
			},
		],
		["plugin-state", { pluginState: [systemInstallation({ isHidden: true })] }],
		["plugin-state", { pluginState: [systemInstallation({ sortOrder: 3 })] }],
		["plugin-state", { pluginState: [systemInstallation({ config: { unit: "minutes" } })] }],
		["plugin-state", { pluginState: [systemInstallation({ userSettings: { allowNsfw: true } })] }],
		["plugin-state", { pluginState: [systemInstallation({ health: "needs-configuration" })] }],
		["plugin-state", { pluginState: [systemInstallation({ pluginScope: "user" })] }],
		["integrations", { hasIntegrations: true }],
		["notification-channels", { hasNotificationChannels: true }],
		["calendar-source-overrides", { hasCalendarSourceOverrides: true }],
		["plugin-drafts", { hasPluginDrafts: true }],
		["assistant", { hasAssistant: true }],
	] as const)("rejects %s", (category, override) => {
		expect(classifyAccountCleanliness(cleanState(override))).toBe(category);
	});
});

layer(
	BackupAccountCleanliness.layer.pipe(
		Layer.provide(Layer.mergeAll(AuthRepository.layer, AutomationsRepository.layer)),
		Layer.provideMerge(CalendarSourcesServiceLive),
		Layer.provideMerge(revisionDatabaseLayer),
		Layer.provide(makeAppConfigLayer()),
	),
)((test) => {
	test.effect(
		"protects a deliberately empty Home while allowing a pristine restore target",
		() =>
			Effect.gen(function* () {
				const cleanliness = yield* BackupAccountCleanliness;
				const database = yield* DatabaseSession;
				const userId = UserId.make(yield* randomUuid);
				yield* database.run((db) =>
					db
						.insert(tables.user)
						.values({ id: userId, name: "Target", email: `${userId}@example.com` }),
				);
				const applications = yield* ApplicationsRepository.make;
				expect(yield* applications.defaultFor(userId)).toBeNull();
				yield* applications.save({
					userId,
					home: [],
					id: userId,
					revision: 1,
					isDefault: true,
					previousHome: [],
				});
				const otherId = yield* randomUuid;
				yield* applications.save({
					userId,
					home: [],
					id: otherId,
					revision: 1,
					isDefault: false,
					previousHome: null,
				});
				yield* applications.save({
					userId,
					home: [],
					id: userId,
					revision: 2,
					isDefault: true,
					previousHome: null,
				});
				expect((yield* applications.defaultFor(userId))?.revision).toBe(2);
				expect(yield* applications.defaultFor(UserId.make(otherId))).toBeNull();
				const revisions = yield* database.run((db) =>
					db
						.select({
							id: tables.applicationRevision.applicationId,
							revision: tables.applicationRevision.revision,
						})
						.from(tables.applicationRevision)
						.where(inArray(tables.applicationRevision.applicationId, [userId, otherId])),
				);
				expect(revisions).toHaveLength(3);
				expect(revisions.filter((row) => row.id === otherId)).toEqual([
					{ id: otherId, revision: 1 },
				]);
				expect(yield* Effect.flip(cleanliness.assertAccountIsClean(userId))).toMatchObject({
					reason: { category: "preferences", code: "account-not-clean" },
				});
			}),
		testTimeout,
	);
	test.effect(
		"checks bootstrap identity and retained reminder fences without loading rows",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const reads = yield* BackupExportRepository.make;
				const userId = UserId.make(yield* randomUuid);
				const reminderId = yield* randomUuid;
				yield* database.run((db) =>
					db
						.insert(tables.user)
						.values({ id: userId, name: "Restore target", email: `${userId}@example.com` }),
				);
				const packageValue = revisionPackage("bootstrap-identity");
				const installed = yield* installRevisionPackage({
					...packageValue,
					manifest: { ...packageValue.manifest, hooks: [], signalSchemas: [] },
				});
				yield* database.run((db) =>
					db.insert(tables.entity).values([
						{ userId, name: "Kernel", entitySchemaSlug: "record" },
						{
							userId,
							name: "Plugin",
							entitySchemaSlug: "record",
							entitySchemaPluginId: installed.pluginId,
						},
					]),
				);
				expect((yield* reads.inspectRestoreTarget(userId))?.hasNonBootstrapEntities).toBe(false);
				yield* database.run((db) =>
					db
						.insert(tables.entity)
						.values({ userId, name: "Duplicate", entitySchemaSlug: "record" }),
				);
				expect((yield* reads.inspectRestoreTarget(userId))?.hasNonBootstrapEntities).toBe(true);
				yield* database.run((db) =>
					db
						.insert(tables.reminder)
						.values({ userId, id: reminderId, state: "cancelled", removedAt: new Date(0) }),
				);
				expect((yield* reads.inspectRestoreTarget(userId))?.hasReminders).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"rejects externally identified entities through the aggregate inspection",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const reads = yield* BackupExportRepository.make;
				const userId = UserId.make(yield* randomUuid);
				yield* database.run((db) =>
					db
						.insert(tables.user)
						.values({ id: userId, name: "External target", email: `${userId}@example.com` }),
				);
				yield* database.run((db) =>
					db
						.insert(tables.entity)
						.values({
							userId,
							name: "External",
							externalId: "external",
							entitySchemaSlug: "record",
						}),
				);
				expect((yield* reads.inspectRestoreTarget(userId))?.hasNonBootstrapEntities).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"rejects restores onto an account with a calendar source override",
		() =>
			Effect.gen(function* () {
				const cleanliness = yield* BackupAccountCleanliness;
				const calendar = yield* CalendarSourcesService;
				const packageValue = calendarSourcePackage("calendar");
				const installed = yield* installRevisionPackage({
					...packageValue,
					manifest: { ...packageValue.manifest, hooks: [], signalSchemas: [] },
				});
				yield* cleanliness.assertAccountIsClean(UserId.make("owner"));
				yield* calendar.setVisibility(
					{ id: UserId.make("owner") },
					{
						isHidden: true,
						slug: CalendarSourceSlug.make("dates"),
						pluginId: PluginId.make(installed.pluginId),
					},
				);
				const error = yield* Effect.flip(cleanliness.assertAccountIsClean(UserId.make("owner")));
				expect(error).toMatchObject({
					reason: { code: "account-not-clean", category: "calendar-source-overrides" },
				});
			}),
		testTimeout,
	);
});
