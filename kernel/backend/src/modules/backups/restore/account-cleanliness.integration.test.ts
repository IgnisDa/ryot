import { describe, expect, it } from "bun:test";

import {
	CalendarSourceSlug,
	NotificationSubscriptionId,
	PluginId,
	SavedViewId,
	SignalSchemaSlug,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import type { SavedViewDefinition } from "@ryot-io/definitions/snapshot";
import { materializeSavedView } from "@ryot-io/definitions/source";
import { column, document, field, pluginId, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { objectContaining } from "@ryot-io/testing/matchers";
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
import { DefinitionRepository } from "#modules/definitions/repository";
import { seedKernelDefinitions } from "#modules/definitions/test-support";
import { definitionText } from "#modules/definitions/text";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { BackupExportRepository } from "../export/repository";
import { publicationDefinition } from "../publications.test-support";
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
		homeSavedView: null,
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
	savedViews: [],
	pluginState: [],
	hasEvents: false,
	hasAssistant: false,
	hasReminders: false,
	hasPluginDrafts: false,
	expectedSavedViews: [],
	hasIntegrations: false,
	hasPublications: false,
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

const query = table("entity", "entity");
const authoredQuery = (limit = 20) =>
	document({
		entities: rows(query, {
			limit,
			fields: [field("id", column(query, "id")), field("owner", pluginId({ kind: "self" }))],
		}),
	});

const authoredView = (limit = 20) => ({
	icon: "box",
	sortOrder: 0,
	settings: {},
	arguments: {},
	slug: "catalog",
	name: { key: "test.catalog" },
	dataSources: authoredQuery(limit),
	renderer: { exportName: "catalog", kind: "plugin" as const },
});

const viewClient = {
	homeView: "catalog",
	exports: {
		catalog: {
			kind: "page" as const,
			entry: "client/catalog.tsx",
			settingsSchema: { fields: {} },
			automaticEntityPresentations: false,
		},
	},
};

const sourceView = (owner = "example-plugin-id", limit = 20) =>
	materializeSavedView(authoredView(limit), owner, viewClient);

const builtinView = (
	definition: SavedViewDefinition,
	installationId = "state-id",
): AccountCleanlinessState["savedViews"][number] => ({
	...definition,
	isHidden: false,
	isBuiltin: true,
	createdAt: null,
	updatedAt: null,
	name: definitionText(definition.pluginId, definition.name),
	id: SavedViewId.make(`builtin-${definition.pluginId}-${definition.slug}`),
	pluginInstallationId: definition.pluginId === null ? null : installationId,
	reference:
		definition.pluginId === null
			? { kind: "kernel", slug: definition.slug }
			: { kind: "plugin", slug: definition.slug, pluginId: PluginId.make(definition.pluginId) },
});

layer(SavedViewsRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
	test.effect(
		"compares account defaults with its persisted installation-scoped definitions",
		() =>
			Effect.gen(function* () {
				const userId = UserId.make("recipient");
				const definitions = yield* DefinitionRepository;
				const savedViews = yield* SavedViewsRepository;
				const installations = yield* PluginInstallationRepository;
				yield* seedKernelDefinitions();
				const packageValue = revisionPackage("late-system");
				const installed = yield* installRevisionPackage({
					...packageValue,
					manifest: { ...packageValue.manifest, client: viewClient, savedViews: [authoredView()] },
				});
				const global = yield* definitions.getGlobalSnapshot;
				const account = yield* definitions.getUserSnapshot(userId, { listed: true });
				const actual = yield* savedViews.listForBackup(userId);
				expect(
					Object.values(global.savedViews)
						.map(({ slug }) => slug)
						.sort(),
				).toEqual(["analytics", "calendar", "catalog", "collections"]);
				expect(actual.map(({ reference }) => reference)).toEqual([
					{ kind: "kernel", slug: "collections" },
					{ kind: "kernel", slug: "calendar" },
					{ kind: "kernel", slug: "analytics" },
				]);
				expect(yield* installations.listHydratedForUser(userId)).toEqual([]);
				expect(
					classifyAccountCleanliness(
						cleanState({
							savedViews: actual,
							expectedSavedViews: Object.values(global.savedViews),
						}),
					),
				).toBe("saved-views");
				expect(
					classifyAccountCleanliness(
						cleanState({
							savedViews: actual,
							expectedSavedViews: Object.values(account.savedViews),
						}),
					),
				).toBeNull();
				yield* installations.provisionSystemInstallationsForUser(userId);
				const provisioned = yield* savedViews.listForBackup(userId);
				expect(provisioned).toContainEqual<unknown>(
					objectContaining({
						reference: { kind: "plugin", slug: "catalog", pluginId: installed.pluginId },
						renderer: { kind: "plugin", exportName: "catalog", pluginId: installed.pluginId },
					}),
				);
				expect(
					classifyAccountCleanliness(
						cleanState({
							savedViews: provisioned,
							pluginState: yield* installations.listHydratedForUser(userId),
							expectedSavedViews: Object.values(
								(yield* definitions.getUserSnapshot(userId, { listed: true })).savedViews,
							),
						}),
					),
				).toBeNull();
				const kernelView = kernelDefinitionSource().savedViews[0];
				assert(kernelView);
				yield* savedViews.create(userId, {
					...kernelView,
					userId,
					slug: "sentinel",
					sort: kernelView.sort ?? null,
					filter: kernelView.filter ?? null,
					arguments: kernelView.arguments ?? {},
					name: "Destination must survive preflight",
				});
				expect(
					classifyAccountCleanliness(
						cleanState({
							savedViews: yield* savedViews.listForBackup(userId),
							pluginState: yield* installations.listHydratedForUser(userId),
							expectedSavedViews: Object.values(
								(yield* definitions.getUserSnapshot(userId, { listed: true })).savedViews,
							),
						}),
					),
				).toBe("saved-views");
			}),
		testTimeout,
	);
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

	it("accepts materialized self queries and ignores display labels in owner identity", () => {
		const definition = sourceView();
		expect(
			classifyAccountCleanliness(
				cleanState({
					pluginState: [systemInstallation()],
					savedViews: [builtinView(definition)],
					expectedSavedViews: [{ ...definition, arguments: {}, dataSources: authoredQuery() }],
				}),
			),
		).toBeNull();
	});

	it("accepts independent same-named default views", () => {
		const first = sourceView();
		const second = sourceView("second-owner");
		expect(
			classifyAccountCleanliness(
				cleanState({
					expectedSavedViews: [first, second],
					savedViews: [builtinView(second, "second-state"), builtinView(first)],
					pluginState: [
						systemInstallation(),
						systemInstallation({ id: "second-state", pluginId: "second-owner" }),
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

	it.each([
		["hidden", { isHidden: true }],
		["order", { sortOrder: 2 }],
		["layout", { settings: { layout: "table" } }],
		["workspace", { pluginInstallationId: "second-state" }],
		[
			"definition owner",
			{ reference: { kind: "plugin", slug: "catalog", pluginId: PluginId.make("second-owner") } },
		],
		[
			"renderer owner",
			{ renderer: { kind: "plugin", exportName: "catalog", pluginId: "second-owner" } },
		],
		["query owner", { arguments: {}, dataSources: sourceView("second-owner").dataSources }],
	] as const)("rejects a modified default view %s", (_field, change) => {
		const definition = sourceView();
		expect(
			classifyAccountCleanliness(
				cleanState({
					pluginState: [systemInstallation()],
					savedViews: [{ ...builtinView(definition), ...change }],
					expectedSavedViews: [{ ...definition, arguments: {}, dataSources: authoredQuery() }],
				}),
			),
		).toBe("saved-views");
	});

	it("rejects an edited query after self materialization", () => {
		const definition = sourceView();
		expect(
			classifyAccountCleanliness(
				cleanState({
					pluginState: [systemInstallation()],
					savedViews: [builtinView(sourceView("example-plugin-id", 21))],
					expectedSavedViews: [{ ...definition, arguments: {}, dataSources: authoredQuery() }],
				}),
			),
		).toBe("saved-views");
	});

	it("does not substitute a same-named foreign view for a kernel default", () => {
		const kernel = kernelDefinitionSource().savedViews[0];
		assert(kernel);
		expect(
			classifyAccountCleanliness(
				cleanState({
					expectedSavedViews: [kernel],
					pluginState: [systemInstallation()],
					savedViews: [builtinView({ ...kernel, pluginId: "example-plugin-id" })],
				}),
			),
		).toBe("saved-views");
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
			"saved-views",
			{
				savedViews: [
					{
						icon: "x",
						settings: {},
						sortOrder: 0,
						arguments: {},
						slug: "custom",
						name: "Custom",
						isHidden: false,
						isBuiltin: false,
						dataSources: null,
						pluginInstallationId: null,
						id: SavedViewId.make("custom-id"),
						createdAt: new Date(0).toISOString(),
						updatedAt: new Date(0).toISOString(),
						renderer: { kind: "kernel", name: "results-table" },
						reference: { kind: "custom", savedViewId: SavedViewId.make("custom-id") },
					},
				],
			},
		],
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
		[
			"plugin-state",
			{
				pluginState: [
					systemInstallation({ homeSavedView: { kind: "kernel", slug: "selected-home" } }),
				],
			},
		],
		["plugin-state", { pluginState: [systemInstallation({ sortOrder: 3 })] }],
		["plugin-state", { pluginState: [systemInstallation({ config: { unit: "minutes" } })] }],
		["plugin-state", { pluginState: [systemInstallation({ userSettings: { allowNsfw: true } })] }],
		["plugin-state", { pluginState: [systemInstallation({ health: "needs-configuration" })] }],
		["plugin-state", { pluginState: [systemInstallation({ pluginScope: "user" })] }],
		["integrations", { hasIntegrations: true }],
		["notification-channels", { hasNotificationChannels: true }],
		["calendar-source-overrides", { hasCalendarSourceOverrides: true }],
		["publications", { hasPublications: true }],
		["plugin-drafts", { hasPluginDrafts: true }],
		["assistant", { hasAssistant: true }],
	] as const)("rejects %s", (category, override) => {
		expect(classifyAccountCleanliness(cleanState(override))).toBe(category);
	});
});

layer(
	BackupAccountCleanliness.layer.pipe(
		Layer.provide(
			Layer.mergeAll(AuthRepository.layer, SavedViewsRepository.layer, AutomationsRepository.layer),
		),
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
		"reports existing publications through the aggregate inspection",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const reads = yield* BackupExportRepository.make;
				const userId = UserId.make(yield* randomUuid);
				yield* database.run((db) =>
					db
						.insert(tables.user)
						.values({ id: userId, name: "Publishing target", email: `${userId}@example.com` }),
				);
				expect((yield* reads.inspectRestoreTarget(userId))?.hasPublications).toBe(false);
				yield* database.run((db) =>
					db
						.insert(tables.publication)
						.values({
							userId,
							icon: "share",
							title: "Shared",
							description: null,
							showOwnerName: false,
							revokedAt: new Date(0),
							definition: publicationDefinition({
								kind: "saved-view",
								reference: { kind: "kernel", slug: "collections" },
							}),
						}),
				);
				expect((yield* reads.inspectRestoreTarget(userId))?.hasPublications).toBe(true);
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
