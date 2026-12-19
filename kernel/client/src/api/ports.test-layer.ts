import { Effect, Layer, Stream } from "effect";

import { AccountApi } from "#/api/account";
import { ApplicationsApi } from "#/api/applications";
import { AssistantApi } from "#/api/assistant";
import { BackupsApi } from "#/api/backups";
import { CalendarSourcesApi } from "#/api/calendar-sources";
import { CollectionsApi } from "#/api/collections";
import { ContentReportsApi } from "#/api/content-reports";
import { EntityProvidersApi } from "#/api/entity-providers";
import { EventsApi } from "#/api/events";
import { ImportsApi } from "#/api/imports";
import { InstanceAdminApi } from "#/api/instance-admin";
import { IntegrationsApi } from "#/api/integrations";
import { LiveUpdatesApi } from "#/api/live-updates";
import { NotificationsApi } from "#/api/notifications";
import { OAuthConnectionsApi } from "#/api/oauth-connections";
import { PluginInstallationsApi } from "#/api/plugin-installations";
import { PluginsApi } from "#/api/plugins";
import { PublicApi } from "#/api/public";
import { PublishingApi } from "#/api/publishing";
import { ReleaseNotesApi } from "#/api/release-notes";
import { RemindersApi } from "#/api/reminders";
import { RyotQLApi } from "#/api/ryotql";
import { UpgradeReportApi } from "#/api/upgrade-report";
import { UploadsApi } from "#/api/uploads";
import { Uploads } from "#/modules/assets/uploads";
import { FileDownloads } from "#/modules/downloads/file";
import { EntityWatchService } from "#/modules/entity-watches/service";
import { ExternalLinks } from "#/modules/external-links/service";
import { PluginManagementService } from "#/modules/plugins/management/service";

// oxlint-disable-next-line effecttsgo/lazy-effect -- Fills service method slots of any arity
export const unused = () => Effect.die("not used");

export const makeLiveUpdatesApi = (overrides: Partial<LiveUpdatesApi["Service"]> = {}) =>
	Layer.succeed(LiveUpdatesApi, { events: unused, populate: unused, ...overrides });

export const makePublicApi = (overrides: Partial<PublicApi["Service"]> = {}) =>
	Layer.succeed(PublicApi, {
		checkHealth: unused,
		getSystemConfig: unused,
		getServerCompatibility: unused,
		...overrides,
	});

export const makeEntityWatchService = (overrides: Partial<EntityWatchService["Service"]> = {}) =>
	Layer.succeed(EntityWatchService, {
		refresh: () => {},
		reconnect: () => {},
		acquire: () => () => {},
		derivedDataUpdates: () => Stream.empty,
		watch: () => ({ update: () => {}, dispose: () => {} }),
		...overrides,
	});

export const makeRyotQLApi = (overrides: Partial<RyotQLApi["Service"]> = {}) =>
	Layer.succeed(RyotQLApi, {
		execute: unused,
		describe: unused,
		executePlugin: unused,
		describePlugin: unused,
		...overrides,
	});

export const makeEventsApi = (overrides: Partial<EventsApi["Service"]> = {}) =>
	Layer.succeed(EventsApi, { create: unused, update: unused, delete: unused, ...overrides });

export const makeCollectionsApi = (overrides: Partial<CollectionsApi["Service"]> = {}) =>
	Layer.succeed(CollectionsApi, {
		create: unused,
		update: unused,
		delete: unused,
		createMembership: unused,
		deleteMembership: unused,
		reorderMembership: unused,
		...overrides,
	});

export const makeCalendarSourcesApi = (overrides: Partial<CalendarSourcesApi["Service"]> = {}) =>
	Layer.succeed(CalendarSourcesApi, { setVisibility: unused, ...overrides });

export const makePluginInstallationsApi = (
	overrides: Partial<PluginInstallationsApi["Service"]> = {},
) =>
	Layer.succeed(PluginInstallationsApi, {
		update: unused,
		inspect: unused,
		install: unused,
		uninstall: unused,
		setPublisher: unused,
		updatePackage: unused,
		discardWorkspace: unused,
		approveActivation: unused,
		declineActivation: unused,
		createExportTicket: unused,
		...overrides,
	});

export const makeUploadsApi = (overrides: Partial<UploadsApi["Service"]> = {}) =>
	Layer.fresh(Uploads.layer).pipe(
		Layer.provideMerge(
			Layer.succeed(UploadsApi, {
				putBytes: unused,
				createIntent: unused,
				resolveDownloads: unused,
				...overrides,
			}),
		),
	);

export const makePluginsApi = (overrides: Partial<PluginsApi["Service"]> = {}) =>
	Layer.succeed(PluginsApi, {
		invoke: unused,
		capture: unused,
		saveCapture: unused,
		revisionClient: unused,
		saveUserSettings: unused,
		resetUserSettings: unused,
		messages: () => Effect.succeed({ catalogs: [] }),
		...overrides,
	});

export const makeEntityProvidersApi = (overrides: Partial<EntityProvidersApi["Service"]> = {}) =>
	Layer.succeed(EntityProvidersApi, {
		search: unused,
		import: unused,
		searchOptions: unused,
		getImportResult: unused,
		...overrides,
	});

export const makeImportsApi = (overrides: Partial<ImportsApi["Service"]> = {}) =>
	Layer.succeed(ImportsApi, {
		createRun: unused,
		cancelRun: unused,
		deleteRun: unused,
		downloadIssues: unused,
		...overrides,
	});

export const makeBackupsApi = (overrides: Partial<BackupsApi["Service"]> = {}) =>
	Layer.succeed(BackupsApi, {
		deleteRun: unused,
		createExport: unused,
		createRestore: unused,
		downloadArchive: unused,
		...overrides,
	});

export const makeIntegrationsApi = (overrides: Partial<IntegrationsApi["Service"]> = {}) =>
	Layer.succeed(IntegrationsApi, {
		sync: unused,
		create: unused,
		delete: unused,
		update: unused,
		...overrides,
	});

const makeNotificationsApi = (overrides: Partial<NotificationsApi["Service"]> = {}) =>
	Layer.succeed(NotificationsApi, {
		testChannels: unused,
		createChannel: unused,
		updateChannel: unused,
		deleteChannel: unused,
		...overrides,
	});

export const makeOAuthConnectionsApi = (overrides: Partial<OAuthConnectionsApi["Service"]> = {}) =>
	Layer.succeed(OAuthConnectionsApi, { create: unused, complete: unused, ...overrides });

export const makeApplicationsApi = (overrides: Partial<ApplicationsApi["Service"]> = {}) =>
	Layer.succeed(ApplicationsApi, {
		get: unused,
		photo: unused,
		history: unused,
		trackers: unused,
		editForms: unused,
		pinAction: unused,
		changeApp: unused,
		uploadPhoto: unused,
		trackerPage: unused,
		arrangement: unused,
		replaceHome: unused,
		revertChange: unused,
		writeTracker: unused,
		applyTracker: unused,
		invokeAction: unused,
		designAccess: unused,
		applyTemplate: unused,
		trackerAccess: unused,
		actionOptions: unused,
		addJournalNote: unused,
		exportTemplate: unused,
		searchTrackers: unused,
		previewTracker: unused,
		previewTemplate: unused,
		setDesignAccess: unused,
		setTrackerAccess: unused,
		replaceSelection: unused,
		updatePagePreference: unused,
		pagePreference: () => Effect.succeed(null),
		journal: () => Effect.succeed({ recent: [] }),
		appDirectory: () =>
			Effect.succeed({
				apps: [
					{
						revision: 0,
						start: "home",
						id: "personal",
						isDefault: true,
						readOnly: false,
						name: "Personal",
						theme: "inherit",
					},
				],
			}),
		...overrides,
	});

export const makePublishingApi = (overrides: Partial<PublishingApi["Service"]> = {}) =>
	Layer.succeed(PublishingApi, {
		page: unused,
		save: unused,
		link: unused,
		rows: unused,
		pages: unused,
		start: unused,
		visit: unused,
		remove: unused,
		addLink: unused,
		preview: unused,
		publish: unused,
		sources: unused,
		audience: unused,
		duplicate: unused,
		resetLink: unused,
		removeLink: unused,
		...overrides,
	});

export const makeUpgradeReportApi = (overrides: Partial<UpgradeReportApi["Service"]> = {}) =>
	Layer.succeed(UpgradeReportApi, { list: unused, ...overrides });

const makeContentReportsApi = (overrides: Partial<ContentReportsApi["Service"]> = {}) =>
	Layer.succeed(ContentReportsApi, {
		flagEntity: unused,
		showEntity: unused,
		reportPlugin: unused,
		...overrides,
	});

export const makeRemindersApi = (overrides: Partial<RemindersApi["Service"]> = {}) =>
	Layer.succeed(RemindersApi, {
		edit: unused,
		create: unused,
		cancel: unused,
		remove: unused,
		deliveryConfiguration: unused,
		...overrides,
	});

export const makeAssistantApi = (overrides: Partial<AssistantApi["Service"]> = {}) =>
	Layer.succeed(AssistantApi, {
		report: unused,
		submit: unused,
		decide: unused,
		answer: unused,
		interrupt: unused,
		revokeConsent: unused,
		deleteProvider: unused,
		configureProvider: unused,
		renameConversation: unused,
		deleteConversation: unused,
		providerMetadata: () => Effect.succeed(null),
		...overrides,
	});

export const makeReleaseNotesApi = (overrides: Partial<ReleaseNotesApi["Service"]> = {}) =>
	Layer.succeed(ReleaseNotesApi, {
		list: unused,
		markSeen: unused,
		unseen: () => Effect.succeed({ releases: [] }),
		...overrides,
	});

export const makeAccountApi = (overrides: Partial<AccountApi["Service"]> = {}) =>
	Layer.succeed(AccountApi, {
		rename: unused,
		selfDeletion: unused,
		createApiKey: unused,
		revokeApiKey: unused,
		checkDeletion: unused,
		refreshAvatar: unused,
		updatePreferences: unused,
		revokeConnectedApp: unused,
		usage: () => Effect.succeed(null),
		initializeInterfaceLocale: unused,
		deletionProof: () => Effect.succeed(null),
		...overrides,
	});

export const makeInstanceAdminApi = (overrides: Partial<InstanceAdminApi["Service"]> = {}) =>
	Layer.succeed(InstanceAdminApi, {
		query: unused,
		listLogs: unused,
		resetUser: unused,
		deleteUser: unused,
		downloadLogs: unused,
		setUserDisabled: unused,
		resetUserPassword: unused,
		reviewContentReport: unused,
		startUserImpersonation: unused,
		...overrides,
	});

export const KernelApiTestLayer = Layer.mergeAll(
	Layer.succeed(FileDownloads, { download: unused }),
	makeRemindersApi(),
	makeContentReportsApi(),
	makeApplicationsApi(),
	makeUpgradeReportApi(),
	Layer.succeed(PluginManagementService, { load: unused, inspect: unused, execute: unused }),
	Layer.succeed(ExternalLinks, {
		open: () => Effect.die("Unused external link"),
		outcome: () => Effect.die("Unused external link"),
	}),
	makeRyotQLApi(),
	makeCollectionsApi(),
	makePublishingApi(),
	makeEventsApi(),
	makeCalendarSourcesApi(),
	makeImportsApi(),
	makeBackupsApi(),
	makeUploadsApi(),
	makePluginsApi(),
	makeAccountApi(),
	makeAssistantApi(),
	makeIntegrationsApi(),
	makeNotificationsApi(),
	makeOAuthConnectionsApi(),
	makeLiveUpdatesApi(),
	makeEntityProvidersApi(),
	makeEntityWatchService(),
	makePluginInstallationsApi(),
	makeReleaseNotesApi(),
);
